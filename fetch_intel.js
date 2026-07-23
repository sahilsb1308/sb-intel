const https = require('https');
const { google } = require('googleapis');

const SHEET_ID = '1sedfS_AUUgJXCNYfqSBvNCWH3B6T4W7zaoUeXxwqJEg';
const SHEET_TAB = 'Intel';

const BRANDS = [
  { name: 'Swiss Beauty',     pageId: '856739657686939',  col: 'B' },
  { name: 'Mars Cosmetics',   pageId: '442006759304120',  col: 'D' },
  { name: 'Renee Cosmetics',  pageId: '1565982040082567', col: 'F' },
  { name: 'SUGAR Cosmetics',  pageId: '100116710332265',  col: 'H' },
  { name: 'Maybelline India', pageId: '143141079033737',  col: 'J' },
  { name: 'Insight Cosmetics',pageId: '184922985001575',  col: 'L' },
];

function httpGet(url) {
  return new Promise((resolve, reject) => {
    https.get(url, res => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); }
        catch (e) { reject(new Error('JSON parse error: ' + data.slice(0, 200))); }
      });
    }).on('error', reject);
  });
}

async function fetchBrandAds(brand, token) {
  const params = new URLSearchParams({
    fields: 'id,page_name,ad_creative_link_title,ad_delivery_start_time,ad_snapshot_url',
    ad_active_status: 'ACTIVE',
    ad_reached_countries: '["IN"]',
    search_page_ids: `["${brand.pageId}"]`,
    limit: '50',
    access_token: token,
  });
  const url = `https://graph.facebook.com/v21.0/ads_archive?${params}`;
  const res = await httpGet(url);
  if (res.error) throw new Error(`${brand.name}: ${res.error.message}`);
  return {
    brand: brand.name,
    col: brand.col,
    total: res.paging?.cursors ? (res.data?.length || 0) : (res.data?.length || 0),
    ads: (res.data || []).map(ad => ({
      title: (ad.ad_creative_link_title || '').split('|')[0].trim(),
      ts: ad.ad_delivery_start_time,
      url: ad.ad_snapshot_url,
    })),
  };
}

function adToCell(ad) {
  const date = ad.ts
    ? new Date(ad.ts * 1000).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
    : '';
  const label = (ad.title && ad.title !== 'instagram.com')
    ? `${ad.title} (${date})`
    : `View Ad (${date})`;
  return `=HYPERLINK("${ad.url}","${label.replace(/"/g, "'")}")`;
}

async function updateSheet(results) {
  const saJson = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  const credentials = JSON.parse(saJson);
  const auth = new google.auth.GoogleAuth({
    credentials,
    scopes: ['https://www.googleapis.com/auth/spreadsheets'],
  });
  const sheets = google.sheets({ version: 'v4', auth });

  // Clear data rows
  await sheets.spreadsheets.values.clear({
    spreadsheetId: SHEET_ID,
    range: `${SHEET_TAB}!A3:M1000`,
  });

  for (const { brand, col, ads } of results) {
    if (!ads.length) { console.log(`  ${brand}: 0 ads`); continue; }
    const values = ads.map(ad => [adToCell(ad)]);
    const range = `${SHEET_TAB}!${col}3:${col}${2 + ads.length}`;
    await sheets.spreadsheets.values.update({
      spreadsheetId: SHEET_ID,
      range,
      valueInputOption: 'USER_ENTERED',
      requestBody: { values },
    });
    console.log(`  ${brand}: wrote ${ads.length} ads → col ${col}`);
  }
}

async function main() {
  const token = process.env.FACEBOOK_ACCESS_TOKEN;
  if (!token) throw new Error('FACEBOOK_ACCESS_TOKEN env var not set');
  if (!process.env.GOOGLE_SERVICE_ACCOUNT_JSON) throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON env var not set');

  console.log('Fetching ads for all brands...');
  const results = await Promise.all(BRANDS.map(b => fetchBrandAds(b, token)));

  console.log('\nUpdating Google Sheet...');
  await updateSheet(results);

  // Build summary for n8n / email report
  const summary = results.map(r => ({
    brand: r.brand,
    activeAds: r.ads.length,
    topHooks: r.ads
      .filter(a => a.title && a.title !== 'instagram.com')
      .slice(0, 3)
      .map(a => a.title),
  }));

  // Print JSON summary so GitHub Actions can capture it
  console.log('\n--- SUMMARY_JSON_START ---');
  console.log(JSON.stringify(summary, null, 2));
  console.log('--- SUMMARY_JSON_END ---');

  // If N8N_WEBHOOK_URL is set, post results there
  const webhookUrl = process.env.N8N_WEBHOOK_URL;
  if (webhookUrl) {
    const body = JSON.stringify({ date: new Date().toISOString().slice(0, 10), brands: summary });
    const url = new URL(webhookUrl);
    await new Promise((resolve, reject) => {
      const req = https.request({
        hostname: url.hostname,
        path: url.pathname + url.search,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
      }, res => { let d = ''; res.on('data', c => d += c); res.on('end', () => { console.log('n8n webhook:', res.statusCode); resolve(); }); });
      req.on('error', reject);
      req.write(body);
      req.end();
    });
  }

  console.log('\nDone.');
}

main().catch(err => { console.error('ERROR:', err.message); process.exit(1); });
