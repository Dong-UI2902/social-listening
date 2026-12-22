import { all } from '../db.ts';
import { extractListing } from './extract.ts';
import { analyzeStoredReviews } from './incidents.ts';
import { getSetting } from './settings.ts';

/**
 * Cập nhật dữ kiện suy ra (luật, không gọi AI): thông số listing + sự cố trong review.
 * Gọi sau khi Agent nộp trang / nguồn trả review, và một lần lúc khởi động. Chạy lại không thêm dòng trùng.
 */
export async function refreshDerived(shopIds: number[] | null = null): Promise<{ listings: number; facts: number; incidents: number }> {
  // Luật mới (extract-2, incident-2) chờ duyệt: trên bản chính chỉ chạy khi settings.ffm_derive = 'on'. Bản sao thử nghiệm (RADAR_NO_SCHEDULER) luôn chạy.
  if (!process.env.RADAR_NO_SCHEDULER && getSetting('ffm_derive') !== 'on') return { listings: 0, facts: 0, incidents: 0 };
  const ids = shopIds?.length
    ? all<{ id: number }>(`SELECT id FROM lead_listings WHERE shop_id IN (${shopIds.map((x) => Number(x)).join(',')})`)
    : all<{ id: number }>('SELECT id FROM lead_listings');
  let facts = 0;
  for (const { id } of ids) facts += (await extractListing(id, { useLlm: false }))?.facts.length ?? 0;
  const inc = await analyzeStoredReviews({ writeObs: true });
  return { listings: ids.length, facts, incidents: inc.with_incident };
}

/** Gọi kiểu "bắn rồi quên" từ luồng cũ: lỗi chỉ ghi log, không làm hỏng luồng cũ. */
export function refreshDerivedLater(shopIds: number[] | null = null): void {
  refreshDerived(shopIds).catch((e) => console.error('[dữ kiện suy ra]', (e as Error).message));
}
