import type { Env } from "./env";
import { META_API_VERSION } from "./meta";

export interface DashboardStats {
  project: string;
  periodDays: number;
  generatedAt: string;
  totals: {
    sessions: number;
    pageViews: number;
    viewContents: number;
    initiateCheckouts: number;
    leads: number;
    sales: number;
    revenue: number;
    averageTicket: number;
    matchedSalesPercent: number;
    adSpend: number;
    impressions: number;
    clicks: number;
    ctr: number | null;
    cpc: number | null;
    cpa: number | null;
    roas: number | null;
  };
  funnel: { step: string; count: number; conversionFromPrevious: number | null }[];
  byCampaign: {
    campaign: string;
    sessions: number;
    sales: number;
    revenue: number;
    spend: number;
  }[];
  delivery: { sent: number; failed: number; pending: number };
  health: { eventsWithFbp: number; eventsWithFbc: number; pixelBlockedPercent: number; fbpRecoveredByServer: number; lastSpendSync: string | null; lastSpendSyncStatus: string | null };
  recentSales: { orderId: string; value: number; status: string; matched: boolean; createdAt: string }[];
  recentLeads: { name: string | null; origin: string | null; createdAt: string }[];
}

function since(days: number): string {
  return `datetime('now', '-${days} days')`;
}

export async function getDashboardStats(env: Env, periodDays: number): Promise<DashboardStats> {
  const days = [1, 7, 30, 90].includes(periodDays) ? periodDays : 30;
  const slug = env.PROJECT_SLUG;
  const db = env.DB;

  const count = async (sql: string, ...binds: unknown[]): Promise<number> => {
    const row = await db.prepare(sql).bind(...binds).first<{ n: number }>();
    return row?.n ?? 0;
  };

  const sessions = await count(
    `SELECT COUNT(*) n FROM sessions WHERE project_slug=? AND created_at >= ${since(days)}`,
    slug,
  );
  const eventCount = (name: string) =>
    count(
      `SELECT COUNT(*) n FROM events WHERE project_slug=? AND event_name=? AND created_at >= ${since(days)}`,
      slug,
      name,
    );
  const [pageViews, viewContents, initiateCheckouts, leads] = await Promise.all([
    eventCount("PageView"),
    eventCount("ViewContent"),
    eventCount("InitiateCheckout"),
    count(`SELECT COUNT(*) n FROM leads WHERE project_slug=? AND created_at >= ${since(days)}`, slug),
  ]);

  const salesRow = await db
    .prepare(
      `SELECT COUNT(*) sales, COALESCE(SUM(total_value),0) revenue,
              COALESCE(SUM(matched_click),0) matched
       FROM orders WHERE project_slug=? AND status='paid' AND created_at >= ${since(days)}`,
    )
    .bind(slug)
    .first<{ sales: number; revenue: number; matched: number }>();
  const sales = salesRow?.sales ?? 0;
  const revenue = Math.round((salesRow?.revenue ?? 0) * 100) / 100;

  const spendRow = await db
    .prepare(
      `SELECT COALESCE(SUM(spend),0) spend, COALESCE(SUM(impressions),0) impressions, COALESCE(SUM(clicks),0) clicks FROM ad_spend_daily
       WHERE project_slug=? AND date >= date('now', '-${days} days')`,
    )
    .bind(slug)
    .first<{ spend: number; impressions: number; clicks: number }>();
  const adSpend = Math.round((spendRow?.spend ?? 0) * 100) / 100;

  const steps = [
    { step: "Sessões", count: sessions },
    { step: "PageView", count: pageViews },
    { step: "ViewContent", count: viewContents },
    { step: "InitiateCheckout", count: initiateCheckouts },
    { step: "Leads", count: leads },
    { step: "Vendas", count: sales },
  ];
  const funnel = steps.map((s, i) => ({
    ...s,
    conversionFromPrevious:
      i === 0 || steps[i - 1].count === 0 ? null : Math.round((s.count / steps[i - 1].count) * 1000) / 10,
  }));

  const { results: campaignRows } = await db
    .prepare(
      `SELECT COALESCE(NULLIF(s.utm_campaign,''),'(sem campanha)') campaign,
              COUNT(DISTINCT s.click_id) sessions,
              COUNT(DISTINCT CASE WHEN o.status='paid' THEN o.order_id END) sales,
              COALESCE(SUM(CASE WHEN o.status='paid' THEN o.total_value END),0) revenue
       FROM sessions s
       LEFT JOIN orders o ON o.click_id = s.click_id AND o.project_slug = s.project_slug
       WHERE s.project_slug=? AND s.created_at >= ${since(days)}
       GROUP BY campaign ORDER BY revenue DESC, sessions DESC LIMIT 20`,
    )
    .bind(slug)
    .all<{ campaign: string; sessions: number; sales: number; revenue: number }>();

  const { results: spendRows } = await db
    .prepare(
      `SELECT campaign_id, campaign_name, COALESCE(SUM(spend),0) spend FROM ad_spend_daily
       WHERE project_slug=? AND date >= date('now', '-${days} days')
       GROUP BY campaign_id, campaign_name`,
    )
    .bind(slug)
    .all<{ campaign_id: string; campaign_name: string | null; spend: number }>();
  // Casa gasto por nome da campanha OU pelo ID dentro da UTM
  // (utm_campaign={{campaign.name}}|{{campaign.id}} também funciona).
  const spendFor = (campaign: string): number => {
    let total = 0;
    for (const row of spendRows) {
      if (row.campaign_name === campaign || campaign.includes(row.campaign_id)) total += row.spend;
    }
    return total;
  };

  const deliveryRow = await db
    .prepare(
      `SELECT
         SUM(CASE WHEN status='sent' THEN 1 ELSE 0 END) sent,
         SUM(CASE WHEN status='failed' THEN 1 ELSE 0 END) failed,
         SUM(CASE WHEN status='pending' THEN 1 ELSE 0 END) pending
       FROM meta_deliveries WHERE project_slug=? AND created_at >= ${since(days)}`,
    )
    .bind(slug)
    .first<{ sent: number | null; failed: number | null; pending: number | null }>();

  const healthRow = await db
    .prepare(
      `SELECT COUNT(*) total,
              SUM(CASE WHEN fbp_source IS NOT NULL AND fbp_source <> 'none' THEN 1 ELSE 0 END) with_fbp,
              SUM(CASE WHEN fbc_source IS NOT NULL AND fbc_source <> 'none' THEN 1 ELSE 0 END) with_fbc,
              SUM(CASE WHEN pixel_blocked=1 THEN 1 ELSE 0 END) pixel_blocked,
              SUM(CASE WHEN fbp_source='server' THEN 1 ELSE 0 END) fbp_server
       FROM events WHERE project_slug=? AND source='browser' AND created_at >= ${since(days)}`,
    )
    .bind(slug)
    .first<{
      total: number;
      with_fbp: number | null;
      with_fbc: number | null;
      pixel_blocked: number | null;
      fbp_server: number | null;
    }>();
  const lastSync = await db
    .prepare(`SELECT status, created_at FROM sync_log WHERE project_slug=? ORDER BY id DESC LIMIT 1`)
    .bind(slug)
    .first<{ status: string; created_at: string }>();

  const { results: recentSales } = await db
    .prepare(
      `SELECT order_id, total_value, status, matched_click, created_at FROM orders
       WHERE project_slug=? ORDER BY created_at DESC LIMIT 10`,
    )
    .bind(slug)
    .all<{ order_id: string; total_value: number; status: string; matched_click: number; created_at: string }>();

  const { results: recentLeads } = await db
    .prepare(
      `SELECT name, origin, created_at FROM leads WHERE project_slug=? ORDER BY created_at DESC LIMIT 10`,
    )
    .bind(slug)
    .all<{ name: string | null; origin: string | null; created_at: string }>();

  return {
    project: env.PROJECT_NAME,
    periodDays: days,
    generatedAt: new Date().toISOString(),
    totals: {
      sessions,
      pageViews,
      viewContents,
      initiateCheckouts,
      leads,
      sales,
      revenue,
      averageTicket: sales ? Math.round((revenue / sales) * 100) / 100 : 0,
      matchedSalesPercent: sales ? Math.round(((salesRow?.matched ?? 0) / sales) * 1000) / 10 : 0,
      adSpend,
      impressions: spendRow?.impressions ?? 0,
      clicks: spendRow?.clicks ?? 0,
      ctr: spendRow?.impressions
        ? Math.round(((spendRow.clicks ?? 0) / spendRow.impressions) * 10000) / 100
        : null,
      cpc: spendRow?.clicks ? Math.round((adSpend / spendRow.clicks) * 100) / 100 : null,
      cpa: sales && adSpend ? Math.round((adSpend / sales) * 100) / 100 : null,
      roas: adSpend ? Math.round((revenue / adSpend) * 100) / 100 : null,
    },
    funnel,
    byCampaign: campaignRows.map((r) => ({
      campaign: r.campaign,
      sessions: r.sessions,
      sales: r.sales,
      revenue: Math.round(r.revenue * 100) / 100,
      spend: Math.round(spendFor(r.campaign) * 100) / 100,
    })),
    delivery: {
      sent: deliveryRow?.sent ?? 0,
      failed: deliveryRow?.failed ?? 0,
      pending: deliveryRow?.pending ?? 0,
    },
    health: {
      eventsWithFbp: healthRow?.total ? Math.round(((healthRow.with_fbp ?? 0) / healthRow.total) * 1000) / 10 : 0,
      eventsWithFbc: healthRow?.total ? Math.round(((healthRow.with_fbc ?? 0) / healthRow.total) * 1000) / 10 : 0,
      pixelBlockedPercent: healthRow?.total
        ? Math.round(((healthRow.pixel_blocked ?? 0) / healthRow.total) * 1000) / 10
        : 0,
      fbpRecoveredByServer: healthRow?.fbp_server ?? 0,
      lastSpendSync: lastSync?.created_at ?? null,
      lastSpendSyncStatus: lastSync?.status ?? null,
    },
    recentSales: recentSales.map((r) => ({
      orderId: r.order_id,
      value: r.total_value,
      status: r.status,
      matched: r.matched_click === 1,
      createdAt: r.created_at,
    })),
    recentLeads: recentLeads.map((r) => ({ name: r.name, origin: r.origin, createdAt: r.created_at })),
  };
}

/** Busca gasto por campanha na Marketing API e grava no D1 (cron horário). */
export async function syncAdSpend(env: Env): Promise<{ synced: number; skipped?: string }> {
  if (!env.META_ADS_ACCESS_TOKEN || !env.META_AD_ACCOUNT_ID) {
    return { synced: 0, skipped: "META_ADS_ACCESS_TOKEN ou META_AD_ACCOUNT_ID não configurado" };
  }
  const accountId = env.META_AD_ACCOUNT_ID.replace(/^act_/, "");
  const params = new URLSearchParams({
    level: "campaign",
    fields: "campaign_id,campaign_name,spend,impressions,clicks",
    date_preset: "last_30d",
    time_increment: "1",
    limit: "500",
  });
  const response = await fetch(`https://graph.facebook.com/${META_API_VERSION}/act_${accountId}/insights?${params}`, {
    headers: { Authorization: `Bearer ${env.META_ADS_ACCESS_TOKEN}` },
  });
  if (!response.ok) {
    await env.DB.prepare(
      `INSERT INTO sync_log (project_slug, platform, status, error) VALUES (?, 'meta', 'error', ?)`,
    )
      .bind(env.PROJECT_SLUG, `Marketing API HTTP ${response.status}`)
      .run();
    return { synced: 0, skipped: `Marketing API HTTP ${response.status}` };
  }

  const body = (await response.json()) as {
    data?: {
      campaign_id: string;
      campaign_name?: string;
      spend?: string;
      impressions?: string;
      clicks?: string;
      date_start: string;
    }[];
  };

  let synced = 0;
  for (const row of body.data ?? []) {
    await env.DB.prepare(
      `INSERT INTO ad_spend_daily (date, project_slug, campaign_id, campaign_name, spend, impressions, clicks, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(date, project_slug, campaign_id) DO UPDATE SET
         campaign_name=excluded.campaign_name, spend=excluded.spend,
         impressions=excluded.impressions, clicks=excluded.clicks, updated_at=datetime('now')`,
    )
      .bind(
        row.date_start,
        env.PROJECT_SLUG,
        row.campaign_id,
        row.campaign_name ?? null,
        Number(row.spend ?? 0),
        Number(row.impressions ?? 0),
        Number(row.clicks ?? 0),
      )
      .run();
    synced++;
  }
  await env.DB.prepare(
    `INSERT INTO sync_log (project_slug, platform, status, rows_synced) VALUES (?, 'meta', 'ok', ?)`,
  )
    .bind(env.PROJECT_SLUG, synced)
    .run();
  return { synced };
}
