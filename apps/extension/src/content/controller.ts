import type { PrefillReport } from '../shared/messages';
import { asBridge, atsTypeOfUrl, type BackgroundClient } from './bridge';
import { greenhouseMapper } from './greenhouse';
import { leverMapper } from './lever';
import type { AtsMapper } from './mapper';
import { runPrefill } from './prefill';

export const MAPPERS: AtsMapper[] = [greenhouseMapper, leverMapper];

export function mapperFor(url: string): AtsMapper | null {
  return MAPPERS.find((m) => m.matchesUrl(url)) ?? null;
}

/**
 * Per-page controller. It reports OPENED once when an ATS job page loads and PREFILLED after the user
 * asks for a prefill. It acts only on an explicit request from the popup, never on its own.
 */
export class PageController {
  private opened = false;

  constructor(
    private readonly doc: Document,
    private readonly client: BackgroundClient,
    private readonly currentUrl: () => string = () => doc.location.href,
  ) {}

  private get href(): string {
    return this.currentUrl();
  }

  async reportOpened(): Promise<void> {
    if (this.opened || !mapperFor(this.href)) return;
    this.opened = true;
    const atsType = atsTypeOfUrl(this.href);
    await this.client
      .sendEvent({ event: 'OPENED', url: this.href, ...(atsType ? { atsType } : {}) })
      .catch(() => undefined); // not signed in yet: nothing to report
  }

  async prefill(): Promise<PrefillReport> {
    const mapper = mapperFor(this.href);
    if (!mapper) throw new Error('This is not a Greenhouse or Lever page');
    const bundle = await this.client.getPrefill(this.href);
    const report = runPrefill(this.doc, mapper, bundle, asBridge(this.client));
    if (report.filled.length > 0 || report.resumeAttached) {
      const atsType = atsTypeOfUrl(this.href) ?? mapper.name;
      await this.client
        .sendEvent({
          event: 'PREFILLED',
          url: this.href,
          atsType,
          ...(bundle.prefill.job ? { jobId: bundle.prefill.job.id } : {}),
          ...(bundle.resume ? { resumeVersion: bundle.resume.versionId } : {}),
          filledFields: [...report.filled, ...(report.resumeAttached ? ['resume'] : [])],
        })
        .catch(() => report.warnings.push('Could not record this prefill in your dashboard.'));
    }
    return report;
  }
}
