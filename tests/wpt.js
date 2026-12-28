const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const timers = require('node:timers/promises');


const MAX_TEST_URLS = 10;
const POLL_INTERVAL_MS = 13000;

class WPTTestRunner {
  constructor() {
    this.prBody = process.env.PR_BODY || '';
    this.wptServer = process.env.WPT_SERVER || 'webpagetest.httparchive.org';
    this.wptApiKey = process.env.WPT_API_KEY || '';
    const normalizedServer = /^https?:\/\//i.test(this.wptServer)
      ? this.wptServer
      : `https://${this.wptServer}`;
    this.serverUrl = normalizedServer.endsWith('/') ? normalizedServer : `${normalizedServer}/`;
    this.testResultsFile = 'comment.md';
    this.commentSizeLimitHit = false;
  }

  /**
   * Get custom metrics from the dist folder
   * @returns {string[]} Custom metrics filenames
   */
  getCustomMetrics() {
    return fs.readdirSync('dist/', { withFileTypes: true })
      .filter(file => file.isFile() && !file.isSymbolicLink() && path.extname(file.name) === '.js')
      .map(file => path.basename(file.name, '.js'));
  }

  /**
   * Get changed custom metrics from the git diff
   * @returns {string[]} Changed custom metrics filenames
   */
  getChangedCustomMetrics() {
    const stdout = execSync('git diff --name-only --diff-filter=ACMRT origin/main', { encoding: 'utf-8' });
    return Array.from(new Set(stdout.split('\n')
      .filter(file => /^dist\/[^/]+\.js$/.test(file) && fs.existsSync(file) && fs.lstatSync(file).isFile())
      .map(file => path.basename(file, '.js'))))
      .sort();
  }

  /**
   * Check if the test results are too big for a comment
   * @param {number} stringLength Length of the test results string
   */
  checkCommentSizeLimit(stringLength) {
    let commentSize = fs.statSync('comment.md', { throwIfNoEntry: false }) ?
      fs.statSync('comment.md', {throwIfNoEntry: false})?.size : 0;

    if (commentSize + stringLength > 64500) {
      this.commentSizeLimitHit = true;
    }

    return this.commentSizeLimitHit;
  }

  /**
   * Run a WebPageTest test and wait for the results
   * @param {string} url URL to test
   * @param {object} options WebPageTest options
   * @returns {Promise<object>} Test results
   */
  async runTestAndWait(url, options = {}) {
    const headers = this.wptApiKey ? { 'X-WPT-API-KEY': this.wptApiKey } : {};
    const body = new URLSearchParams({
      url,
      f: 'json',
      ...(this.wptApiKey ? { k: this.wptApiKey } : {}),
      ...(options.custom ? { custom: options.custom } : {}),
    });

    const startRes = await fetch(new URL('runtest.php', this.serverUrl), {
      method: 'POST',
      headers,
      body,
    });
    if (!startRes.ok) {
      throw new Error(`WPT API error (runtest.php): ${startRes.status} ${startRes.statusText}`);
    }

    const startResponse = await startRes.json();
    const testId = startResponse?.data?.testId;
    if (startResponse?.statusCode !== 200 || !testId) {
      throw new Error(
        `Failed to start WPT test: ${startResponse?.statusCode} ${startResponse?.statusText || ''}`.trim()
      );
    }

    const resultUrl = new URL('jsonResult.php', this.serverUrl);
    resultUrl.searchParams.set('test', testId);

    let response;
    while (true) {
      console.log(
        response?.data?.statusText ||
          response?.statusText ||
          'Testing is in progress, please be patient'
      );
      await timers.setTimeout(POLL_INTERVAL_MS);

      const pollRes = await fetch(resultUrl, { headers });
      if (!pollRes.ok) {
        throw new Error(`WPT API error (jsonResult.php): ${pollRes.status} ${pollRes.statusText}`);
      }

      response = await pollRes.json();
      const statusCode = response?.statusCode;
      if (!(statusCode >= 100 && statusCode < 200)) {
        break;
      }
    }

    if (response?.statusCode !== 200) {
      throw new Error(
        `WPT test ${testId} failed: ${response?.statusCode} ${response?.statusText || ''}`.trim()
      );
    }

    return response;
  }

  /**
   * Run a WebPageTest test for a given URL
   * @param {string} url URL to test
   * @returns {Promise<object>} Custom metrics
   */
  async runWPTTest(url) {
    console.log(`::group::WPT test run for ${url} started`);
    const customMetrics = this.getCustomMetrics();
    const metricsToLog = this.getChangedCustomMetrics();
    const options = { http_method: 'POST', custom: '' };

    customMetrics.forEach(metricName => {
      const metricPath = path.join('dist', `${metricName}.js`);
      if (!fs.lstatSync(metricPath).isFile()) {
        throw new Error(`Refusing to read non-regular metric file: ${metricPath}`);
      }
      options.custom += `[_${metricName}]\n${fs.readFileSync(metricPath, 'utf-8')}\n`;
    });

    try {
      const response = await this.runTestAndWait(url, options);

      if (response.statusCode !== 200) {
        throw new Error(`WPT test run for ${url} failed: ${response.statusText}`);
      }

      const metricsObject = this.extractMetrics(response.data.runs['1'].firstView, customMetrics);
      const metricsToLogObject = this.extractLogMetrics(metricsObject, metricsToLog);
      const metricsToLogString = JSON.stringify(metricsToLogObject, null, 2);

      let WPTResults = `<details><summary>${url}</summary>

[WPT result details](https://webpagetest.httparchive.org/result/${response.data.id}/1/details/#result)\n`,
        metricsObjectResult = `
Changed custom metrics values:
\`\`\`json
${metricsToLogString}
\`\`\`
</details>\n\n`,
        metricsObjectJSON = `
Cannot display changed custom metrics due to comment size limits, \
[view test JSON](https://webpagetest.httparchive.org/jsonResult.php?test=${response.data.id}&pretty=1) instead.
</details>\n\n`;

      if (!this.commentSizeLimitHit && !this.checkCommentSizeLimit(metricsToLogString.length)) {
        fs.appendFileSync(this.testResultsFile, WPTResults + metricsObjectResult);
      } else {
        fs.appendFileSync(this.testResultsFile, WPTResults + metricsObjectJSON);
      }

      console.log('::endgroup::');
      return metricsObject;
    } catch (error) {
      console.error(`WPT test run for ${url} failed:`, error);
      console.log('::endgroup::');
      return null;
    }
  }

  /**
   * Extract custom metrics from the test results
   * @param {object} firstViewData First view data
   * @param {string[]} customMetrics Custom metrics filenames
   * @returns {object} Custom metrics
   */
  extractMetrics(firstViewData, customMetrics) {
    const wptCustomMetrics = {};

    customMetrics.forEach(metricName => {
      let wptCustomMetric = firstViewData[`_${metricName}`];
      try {
        // Some, but not all, custom metrics wrap their return values in JSON.stringify()
        // Some just return the objects. And some have strings which are not JSON!
        // Gotta love the consistency!!!
        //
        // IMHO wrapping the return in JSON.stringify() is best practice, since WebPageTest
        // will do that to save to database and you can run into weird edge cases where it
        // doesn't return data when doing that, so explicitly doing that avoids that when
        // testing in the console* , but we live in an inconsistent world!
        // (* see https://github.com/HTTPArchive/custom-metrics/pull/113#issuecomment-2043937823)
        //
        // Anyway, if it's a string, see if we can parse it back to a JS object to pretty
        // print it, but be prepared for that to fail for non-JSON strings so wrap in try/catch
        // See pipeline: https://github.com/HTTPArchive/data-pipeline/blob/main/modules/import_all.py#L115
        if (typeof wptCustomMetric === 'string') {
          wptCustomMetric = JSON.parse(wptCustomMetric);
        }
      } catch (e) {
        // If it fails, that's OK as we'll just stick with the exact string output anyway
      }
      wptCustomMetrics[`_${metricName}`] = wptCustomMetric;
    });

    return wptCustomMetrics;
  }

  /**
   * Extract custom metrics to log from the test results
   * @param {object} wptCustomMetrics Custom metrics
   * @param {string[]} metricsToLog Changed custom metrics filenames
   * @returns {object} Custom metrics to log
   */
  extractLogMetrics(wptCustomMetrics, metricsToLog) {
    const wptCustomMetricsToLog = {};

    metricsToLog.forEach(metricName => {
      wptCustomMetricsToLog[`_${metricName}`] = wptCustomMetrics[`_${metricName}`];
    });

    return wptCustomMetricsToLog;
  }

  /**
   * Get test websites from the PR description body
   * @returns {string[]} Test websites
   */
  getTestWebsites() {
    const urlPattern = /\b((http|https):\/\/[a-zA-Z0-9.-]+\.[a-zA-Z]{2,6}(\/[a-zA-Z0-9_.-]*)*(\?[a-zA-Z0-9_.-]+=[a-zA-Z0-9%_.-]*)?(#?[a-zA-Z0-9%_.=-]*)?)\b/;
    const urls = this.prBody.split(/\r?\n/).reduce((acc, line, index, lines) => {
      if (line.includes('**Test websites**:')) {
        for (let i = index + 1; i < lines.length; i++) {
          const match = lines[i].match(urlPattern);
          if (match) {
            acc.push(match[1]);
          }
        }
      }
      return acc;
    }, []);
    return urls.slice(0, MAX_TEST_URLS);
  }

  /**
   * Run all test websites from the PR description body
   */
  async runTests() {
    if (!this.prBody) {
      console.log('No PR description body found.');
    }

    const urls = this.getTestWebsites();
    if (urls.length > 0) {
      for (const url of urls) {
        await this.runWPTTest(url);
      }
    } else {
      console.log('No test websites found.');
    }
  }
}


// Run the tests from the command line
if (require.main === module) {
  const runner = new WPTTestRunner();
  runner.runTests();

  // Run a single test from the command line
  const url = process.argv[2]
  if (url) {
    runner.runWPTTest(url);
  }
}

module.exports = { WPTTestRunner };
