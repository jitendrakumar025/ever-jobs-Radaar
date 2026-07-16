import { Logger } from '@nestjs/common';
import type { Browser, Page, LaunchOptions, BrowserContextOptions } from 'playwright';
import { STEALTH_INIT_SCRIPT, USER_AGENT_POOL, VIEWPORT_POOL } from './stealth-scripts';

/** Options passed to `BrowserPool.getPage()`. */
export interface BrowserPageOptions {
  /** Proxy server URL (e.g. `http://proxy:8080` or `socks5://proxy:1080`). */
  proxy?: string;
  /** Navigation timeout in seconds (used by the caller, not the pool). */
  timeout?: number;
  /**
   * Enable stealth mode for anti-bot evasion.
   * When true, injects scripts to mask webdriver detection, randomizes
   * UA/viewport, and patches browser fingerprinting APIs.
   * Default: false (backwards-compatible).
   */
  stealth?: boolean;
}

/**
 * Shared singleton browser pool for headless Chromium scraping.
 *
 * Usage:
 *   const page = await BrowserPool.getPage();
 *   try { ... } finally { await page.close(); }
 *
 * For anti-bot protected sites:
 *   const page = await BrowserPool.getPage({ stealth: true, proxy });
 *
 * Call `BrowserPool.close()` on app shutdown (e.g. `onModuleDestroy`).
 */
export class BrowserPool {
  private static browser: Browser | null = null;
  private static launching: Promise<Browser> | null = null;
  private static readonly logger = new Logger(BrowserPool.name);

  /**
   * Default Chromium launch options.
   * `channel: 'chrome'` drives a real Google Chrome binary instead of
   * Playwright's bundled Chromium — part of the patchright fingerprint fix
   * below (see getBrowser()); a real Chrome build avoids fingerprint
   * differences bundled Chromium exposes.
   */
  private static readonly DEFAULT_OPTS: LaunchOptions = {
    headless: process.env.PLAYWRIGHT_HEADLESS !== 'false',
    channel: 'chrome',
    args: [
      '--disable-blink-features=AutomationControlled',
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
    ],
  };

  /** Default (non-stealth) User-Agent string. */
  private static readonly DEFAULT_USER_AGENT = USER_AGENT_POOL[0];

  /** Pick a random element from an array. */
  private static pick<T>(arr: readonly T[]): T {
    return arr[Math.floor(Math.random() * arr.length)];
  }

  /**
   * Playwright's `userAgent` context option only patches the legacy
   * `User-Agent` string — it does NOT touch the `Sec-Ch-Ua*` Client Hints
   * headers, which Chromium generates independently from its real build
   * info. Left unset, those headers leak the literal string "HeadlessChrome"
   * on every request, contradicting whatever desktop-Chrome UA we claim.
   * Confirmed against a real target (Naukri, behind Akamai): identical
   * request/IP, 403 before any page JS ran with the leak present, clean 200
   * with it fixed — this one inconsistency was sufficient on its own to
   * trigger a block, no proxy or IP reputation involved. Must be derived
   * from whichever UA got selected, not hardcoded, since USER_AGENT_POOL
   * spans several Chrome versions/platforms in stealth mode.
   */
  private static clientHintsFor(userAgent: string): Record<string, string> {
    const version = userAgent.match(/Chrome\/(\d+)/)?.[1] ?? '120';
    const platform = userAgent.includes('Windows')
      ? 'Windows'
      : userAgent.includes('Mac OS X')
        ? 'macOS'
        : userAgent.includes('Linux')
          ? 'Linux'
          : 'Windows';

    return {
      'sec-ch-ua': `"Not_A Brand";v="8", "Chromium";v="${version}", "Google Chrome";v="${version}"`,
      'sec-ch-ua-mobile': '?0',
      'sec-ch-ua-platform': `"${platform}"`,
    };
  }

  /**
   * Playwright's `context.proxy.server` must NOT contain credentials —
   * Chromium's `--proxy-server` flag doesn't accept inline auth, and
   * Playwright instead answers the proxy's auth challenge using separate
   * `username`/`password` fields. `createAgent()` in http-client.ts accepts
   * `http://user:pass@host:port` directly (https-proxy-agent parses that
   * itself), but the same string handed to Playwright would silently fail
   * to authenticate — so parse it apart here instead of passing it through.
   */
  private static parseProxy(proxy: string): { server: string; username?: string; password?: string } {
    const withScheme = proxy.includes('://') ? proxy : `http://${proxy}`;
    const url = new URL(withScheme);
    const server = `${url.protocol}//${url.host}`;
    if (url.username) {
      return { server, username: decodeURIComponent(url.username), password: decodeURIComponent(url.password) };
    }
    return { server };
  }

  /**
   * Get (or lazily launch) a shared Chromium browser instance.
   */
  static async getBrowser(): Promise<Browser> {
    if (this.browser?.isConnected()) return this.browser;

    // Prevent multiple concurrent launches
    if (this.launching) return this.launching;

    this.launching = (async () => {
      try {
        this.logger.log('Launching headless Chromium…');

        // Vanilla Playwright issues the CDP `Runtime.enable` command on
        // every session, which leaks a detectable `Runtime.consoleAPICalled`
        // side-channel — Cloudflare (and DataDome) fingerprint this
        // specifically, independent of IP reputation. Confirmed live
        // against Glassdoor: identical requests through a fresh residential
        // proxy still 403'd, which rules out IP-only detection and points
        // at this protocol-level leak instead. `patchright` is Playwright's
        // own source patched to avoid `Runtime.enable` (isolated execution
        // contexts instead) and to strip remaining automation flags — see
        // github.com/Kaliiiiiiiiii-Vinyzu/patchright-nodejs. Left the
        // original `playwright` import commented rather than deleted in
        // case patchright regresses on a site that worked fine before.
        // const { chromium } = await import('playwright');
        const { chromium } = await import('patchright');
        // patchright is a source-level patch of playwright, API-identical
        // but shipping its own (structurally near-identical, nominally
        // distinct) .d.ts — cast at this single boundary so every consumer
        // of BrowserPool.getPage()/getBrowser() keeps typing against
        // `playwright`'s Browser/Page without needing any changes.
        const browser = (await chromium.launch(this.DEFAULT_OPTS)) as unknown as Browser;
        this.browser = browser;
        this.logger.log('Chromium launched');
        return browser;
      } catch (err) {
        // Reset the guard so subsequent calls can retry the launch
        this.launching = null;
        throw err;
      }
    })();

    return this.launching;
  }

  /**
   * Create a fresh page with configurable stealth level.
   * The caller is responsible for closing the page when done.
   *
   * @param opts.proxy    — route all traffic through this proxy server
   * @param opts.stealth  — enable anti-bot evasion (UA/viewport rotation, JS patches)
   */
  static async getPage(opts?: BrowserPageOptions): Promise<Page> {
    const browser = await this.getBrowser();
    const stealth = opts?.stealth ?? false;

    const userAgent = stealth ? this.pick(USER_AGENT_POOL) : this.DEFAULT_USER_AGENT;

    const ctxOpts: BrowserContextOptions = {
      userAgent,
      viewport: stealth ? this.pick(VIEWPORT_POOL) : { width: 1440, height: 900 },
      locale: 'en-US',
      timezoneId: 'America/New_York',
      javaScriptEnabled: true,
      extraHTTPHeaders: this.clientHintsFor(userAgent),
    };

    if (opts?.proxy) {
      ctxOpts.proxy = this.parseProxy(opts.proxy);
    }

    const context = await browser.newContext(ctxOpts);

    if (stealth) {
      await context.addInitScript(STEALTH_INIT_SCRIPT);
    }

    return context.newPage();
  }

  /**
   * Gracefully shut down the browser.
   * Safe to call multiple times.
   */
  static async close(): Promise<void> {
    if (this.browser) {
      this.logger.log('Closing Chromium…');
      await this.browser.close().catch(() => {});
      this.browser = null;
    }
  }
}
