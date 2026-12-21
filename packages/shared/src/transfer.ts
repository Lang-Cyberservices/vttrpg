/** Export e import de campanha (RN-120..122). */

/** Formato do zip exportado; outra versão é recusada na importação. */
export const CAMPAIGN_EXPORT_FORMAT = 'vttrpg-campaign';
export const CAMPAIGN_EXPORT_VERSION = 1;

/** Relatório de `import/check`: o que seria criado e o que impede a importação. */
export interface ImportReportDto {
  ok: boolean;
  /** Nome da campanha no arquivo. */
  name: string | null;
  formatVersion: number | null;
  coreVersion: string | null;
  exportedAt: string | null;
  system: { id: string; version: string | null; installed: string | null } | null;
  counts: Record<string, number>;
  errors: string[];
  warnings: string[];
}
