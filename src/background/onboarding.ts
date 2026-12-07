/** First install: open the welcome page (accessibility settings, then the tour). */
export interface InstalledDetails {
  reason: string;
}

export function shouldOpenWelcome(details: InstalledDetails): boolean {
  // Install only: an extension update must not open tabs.
  return details.reason === 'install';
}
