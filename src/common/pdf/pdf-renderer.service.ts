import { HttpException, Injectable, OnModuleDestroy } from '@nestjs/common';
import { existsSync } from 'fs';
import puppeteer, {
  type Browser,
  type LaunchOptions,
  type Page,
} from 'puppeteer';
import { PDFDocument } from 'pdf-lib';
import { pdfConfig } from './pdf.config';
import { browserLaunchFailed, pdfRenderFailed, singlePageOverflow } from './pdf.errors';

export type RenderHtmlToPdfOptions = {
  html: string;
  contentSelector?: string;
  enforceSinglePage?: boolean;
  maximumHeightMm?: number;
};

const SYSTEM_CHROME_PATHS = [
  '/usr/bin/google-chrome-stable',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium-browser',
  '/usr/bin/chromium',
  '/snap/bin/chromium',
];

const BROWSER_CONNECTION_ERROR =
  /connection closed|target closed|session closed|browser has disconnected|protocol error/i;

@Injectable()
export class PdfRendererService implements OnModuleDestroy {
  private browserPromise?: Promise<Browser>;
  private activeBrowser?: Browser;

  async onModuleDestroy(): Promise<void> {
    await this.closeBrowser();
  }

  async closeBrowser(): Promise<void> {
    const pendingBrowser = this.browserPromise;
    this.browserPromise = undefined;
    this.activeBrowser = undefined;

    if (!pendingBrowser) {
      return;
    }

    const browser = await pendingBrowser.catch(() => null);
    if (!browser) {
      return;
    }

    try {
      await browser.close();
    } catch {
      // Browser may already be gone after a crash or disconnect.
    }
  }

  async renderHtmlToPdf(options: RenderHtmlToPdfOptions): Promise<Buffer> {
    try {
      return await this.renderHtmlToPdfOnce(options);
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }

      if (!this.isBrowserConnectionError(error)) {
        this.rethrowPdfError(error, pdfRenderFailed);
      }

      await this.closeBrowser();

      try {
        return await this.renderHtmlToPdfOnce(options);
      } catch (retryError) {
        this.rethrowPdfError(
          retryError,
          this.isBrowserLaunchError(retryError)
            ? browserLaunchFailed
            : pdfRenderFailed,
        );
      }
    }
  }

  private async renderHtmlToPdfOnce(
    options: RenderHtmlToPdfOptions,
  ): Promise<Buffer> {
    const {
      html,
      contentSelector = '.pdf-content',
      enforceSinglePage = true,
      maximumHeightMm = 277,
    } = options;

    let browser: Browser;
    try {
      browser = await this.getBrowser();
    } catch (error) {
      this.rethrowPdfError(error, browserLaunchFailed);
    }

    let page: Page | undefined;
    try {
      page = await browser.newPage();
      await page.setContent(html, { waitUntil: 'load', timeout: 30_000 });
      await page.emulateMediaType('print');

      if (enforceSinglePage) {
        const layout = await page.evaluate(
          (selector, maxHeightMm) => {
            const content = document.querySelector(selector);
            const probe = document.createElement('div');
            probe.style.cssText = `position:absolute;visibility:hidden;height:${maxHeightMm}mm;width:1px`;
            document.body.appendChild(probe);
            const result = {
              contentHeight: content?.getBoundingClientRect().height ?? Infinity,
              maximumHeight: probe.getBoundingClientRect().height,
            };
            probe.remove();
            return result;
          },
          contentSelector,
          maximumHeightMm,
        );

        if (layout.contentHeight > layout.maximumHeight + 1) {
          throw singlePageOverflow();
        }
      }

      const pdfBytes = await page.pdf({
        format: 'A4',
        printBackground: true,
        preferCSSPageSize: true,
        tagged: true,
      });

      if (enforceSinglePage) {
        const pdfDocument = await PDFDocument.load(pdfBytes);
        if (pdfDocument.getPageCount() !== 1) {
          throw singlePageOverflow();
        }
      }

      return Buffer.from(pdfBytes);
    } finally {
      await page?.close().catch(() => undefined);
    }
  }

  private rethrowPdfError(
    error: unknown,
    fallback: (detail?: string) => HttpException,
  ): never {
    if (error instanceof HttpException) {
      throw error;
    }

    const detail = error instanceof Error ? error.message : String(error);
    throw fallback(detail);
  }

  private async getBrowser(): Promise<Browser> {
    if (this.browserPromise) {
      try {
        const browser = await this.browserPromise;
        if (browser.connected) {
          return browser;
        }
      } catch {
        // Previous launch failed or the cached browser is unusable.
      }

      this.browserPromise = undefined;
      this.activeBrowser = undefined;
    }

    this.browserPromise = this.launchBrowser().catch((error) => {
      this.browserPromise = undefined;
      this.activeBrowser = undefined;
      throw error;
    });

    return this.browserPromise;
  }

  private async launchBrowser(): Promise<Browser> {
    const executablePath = await this.resolveLaunchExecutablePath();
    const browser = await puppeteer.launch({
      ...this.buildLaunchOptions(),
      executablePath,
    });

    this.activeBrowser = browser;
    browser.on('disconnected', () => {
      if (this.activeBrowser === browser) {
        this.browserPromise = undefined;
        this.activeBrowser = undefined;
      }
    });

    return browser;
  }

  private buildLaunchOptions(): LaunchOptions {
    const args = [
      '--disable-dev-shm-usage',
      '--disable-gpu',
      '--font-render-hinting=none',
    ];

    if (pdfConfig.puppeteerNoSandbox) {
      args.push('--no-sandbox', '--disable-setuid-sandbox');
    }

    return {
      headless: true,
      args,
      timeout: 60_000,
    };
  }

  private resolveExecutablePath(): string | undefined {
    if (pdfConfig.puppeteerExecutablePath) {
      return pdfConfig.puppeteerExecutablePath;
    }

    return SYSTEM_CHROME_PATHS.find((candidate) => existsSync(candidate));
  }

  private async resolveLaunchExecutablePath(): Promise<string | undefined> {
    const configuredPath = this.resolveExecutablePath();
    if (configuredPath) {
      return configuredPath;
    }

    try {
      const bundledPath = await puppeteer.executablePath();
      if (bundledPath && existsSync(bundledPath)) {
        return bundledPath;
      }
    } catch {
      // Bundled Chrome unavailable; launch will fail with a clearer error.
    }

    return undefined;
  }

  private isBrowserConnectionError(error: unknown): boolean {
    if (!(error instanceof Error)) {
      return false;
    }

    return (
      error.name === 'ConnectionClosedError' ||
      error.name === 'TargetCloseError' ||
      BROWSER_CONNECTION_ERROR.test(error.message)
    );
  }

  private isBrowserLaunchError(error: unknown): boolean {
    if (!(error instanceof Error)) {
      return false;
    }

    return /failed to launch|browser was not found|could not find chrome|spawn/i.test(
      error.message,
    );
  }
}
