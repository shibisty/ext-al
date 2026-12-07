/** Первая установка: открыть страницу приветствия (настройки доступности, затем тур). */
export interface InstalledDetails {
  reason: string;
}

export function shouldOpenWelcome(details: InstalledDetails): boolean {
  // Только при установке: обновление расширения не должно открывать вкладки.
  return details.reason === 'install';
}
