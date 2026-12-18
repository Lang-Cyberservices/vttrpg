import type { AssetDto } from '@vttrpg/shared';
import { http } from './http.js';

export async function uploadAsset(campaignId: number, file: File): Promise<AssetDto> {
  const form = new FormData();
  form.append('file', file, file.name);
  return (await http.post<{ asset: AssetDto }>(`/campaigns/${campaignId}/assets`, form)).asset;
}
