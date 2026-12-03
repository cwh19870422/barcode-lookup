#!/usr/bin/env node
/**
 * 把商品資料加密成三份檔案，供公開的 GitHub Pages 放置。
 * 沒有鑰匙的人只會拿到亂碼；鑰匙放在 Firebase（登入後才讀得到）。
 *
 * 用法：
 *   JOEDA_BOSS_KEY=<base64> JOEDA_STAFF_KEY=<base64> [JOEDA_STORE_KEY=<base64>] \
 *   node scripts/encrypt-data.js <明碼 data.json 路徑> <repo 資料夾>
 *
 * 輸出（寫進 <repo 資料夾>）：
 *   data.boss.enc   老闆版（含本錢、A~D 批價）
 *   data.store.enc  店內版（內容與老闆版相同，含本錢；用 JOEDA_STORE_KEY。鑰匙只有老闆讀得到，
 *                   員工要在「已登記的店內裝置」上登入，才由 Firebase 的 storeDevices 拿到）
 *   data.staff.enc  員工版（本錢欄位清空；員工在店外登入就只拿到這份，用 JOEDA_STAFF_KEY）
 *   data.meta.json  只有明碼資料的 sha256、筆數、時間；用來判斷資料有沒有變
 *
 * 沒有設定 JOEDA_STORE_KEY 時（過渡期）：維持舊做法——不產生 data.store.enc，員工版內容與老闆版相同（含本錢）。
 *
 * 程式最後一行會印出 CHANGED 或 UNCHANGED（資料沒變就不會寫任何檔案，避免無意義的 commit）。
 * 永遠不要把明碼 data.json / data.json.new commit 進 repo。
 *
 * 資料列格式：[類別序號, 備註, 編號, 條碼, 品名, 本錢(5), 賣A(6), 批B(7), 批C(8), 批D(9), 定價(10)]
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// 資料格式版本；改變輸出格式時調高，才會強制重新產生檔案（2＝舊的兩份；3＝三份：老闆版／店內版／員工版不含本錢）

function die(msg){ console.error('ERROR: ' + msg); process.exit(1); }

const [,, plainPath, repoDir] = process.argv;
if(!plainPath || !repoDir) die('用法：node scripts/encrypt-data.js <明碼 data.json> <repo 資料夾>');
const bossKey = Buffer.from(process.env.JOEDA_BOSS_KEY || '', 'base64');
const staffKey = Buffer.from(process.env.JOEDA_STAFF_KEY || '', 'base64');
const storeKeyRaw = process.env.JOEDA_STORE_KEY || '';
const storeKey = Buffer.from(storeKeyRaw, 'base64');
const useStore = storeKeyRaw.trim() !== '';
const FORMAT = useStore ? 3 : 2;
if(bossKey.length !== 32) die('JOEDA_BOSS_KEY 必須是 32 bytes 的 base64');
if(staffKey.length !== 32) die('JOEDA_STAFF_KEY 必須是 32 bytes 的 base64');
if(bossKey.equals(staffKey)) die('老闆鑰匙與員工鑰匙不可相同');
if(useStore){
  if(storeKey.length !== 32) die('JOEDA_STORE_KEY 必須是 32 bytes 的 base64');
  if(storeKey.equals(bossKey) || storeKey.equals(staffKey)) die('店內鑰匙不可與老闆鑰匙或員工鑰匙相同');
}else{
  console.log('提醒：沒有設定 JOEDA_STORE_KEY，員工版仍含本錢（過渡期做法）。');
}

const plainText = fs.readFileSync(plainPath, 'utf8');
let data;
try{ data = JSON.parse(plainText); }catch(e){ die('data.json 不是有效的 JSON：' + e.message); }
if(!data || !Array.isArray(data.cats) || !Array.isArray(data.rows) || !data.rows.length) die('data.json 格式不對或沒有商品資料');

const sha = crypto.createHash('sha256').update(plainText).digest('hex');
const metaPath = path.join(repoDir, 'data.meta.json');
const bossPath = path.join(repoDir, 'data.boss.enc');
const staffPath = path.join(repoDir, 'data.staff.enc');
const storePath = path.join(repoDir, 'data.store.enc');

if(fs.existsSync(metaPath) && fs.existsSync(bossPath) && fs.existsSync(staffPath) && (!useStore || fs.existsSync(storePath))){
  try{
    const old = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
    if(old.sha256 === sha && old.format === FORMAT){ console.log('資料沒有變動。'); console.log('UNCHANGED'); process.exit(0); }
  }catch(e){ /* meta 壞掉就重新產生 */ }
}

function encrypt(obj, key){
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(Buffer.from(JSON.stringify(obj), 'utf8')), c.final(), c.getAuthTag()]); // 密文＋16 bytes 驗證碼（和瀏覽器 WebCrypto 格式相同）
  return JSON.stringify({ v: 1, iv: iv.toString('base64'), ct: ct.toString('base64') });
}

// 員工版：本錢欄位（第 5 欄）清空成 null；有設定店內鑰匙時才清（過渡期維持舊做法）
const stripCost = rows => rows.map(r => { const c = r.slice(); c[5] = null; return c; });
const staffData = useStore ? { ...data, rows: stripCost(data.rows) } : data;

// 先自我驗證：解得回來、員工版真的沒有本錢，才寫檔
function decrypt(pkgText, key){
  const p = JSON.parse(pkgText); const buf = Buffer.from(p.ct, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(p.iv, 'base64'));
  d.setAuthTag(buf.subarray(buf.length - 16));
  return JSON.parse(Buffer.concat([d.update(buf.subarray(0, buf.length - 16)), d.final()]).toString('utf8'));
}
const bossEnc = encrypt(data, bossKey), staffEnc = encrypt(staffData, staffKey);
const storeEnc = useStore ? encrypt(data, storeKey) : null;
const b2 = decrypt(bossEnc, bossKey), s2 = decrypt(staffEnc, staffKey);
if(b2.rows.length !== data.rows.length || s2.rows.length !== data.rows.length) die('自我驗證失敗：筆數不符');
const mustFail = (pkg, key, msg) => { try{ decrypt(pkg, key); }catch(e){ return; } die(msg); };
mustFail(staffEnc, bossKey, '自我驗證失敗：老闆鑰匙竟然能解開員工版');
mustFail(bossEnc, staffKey, '自我驗證失敗：員工鑰匙竟然能解開老闆版');
if(useStore){
  const t2 = decrypt(storeEnc, storeKey);
  if(t2.rows.length !== data.rows.length) die('自我驗證失敗：店內版筆數不符');
  if(JSON.stringify(t2.rows) !== JSON.stringify(data.rows)) die('自我驗證失敗：店內版內容與原始資料不同');
  if(s2.rows.some(r => r[5] !== null)) die('自我驗證失敗：員工版還有本錢！');
  if(!data.rows.some(r => typeof r[5] === 'number' && r[5] > 0)) die('自我驗證失敗：原始資料裡找不到任何本錢，資料可能有問題');
  mustFail(storeEnc, staffKey, '自我驗證失敗：員工鑰匙竟然能解開店內版');
  mustFail(storeEnc, bossKey, '自我驗證失敗：老闆鑰匙竟然能解開店內版');
  mustFail(staffEnc, storeKey, '自我驗證失敗：店內鑰匙竟然能解開員工版');
  mustFail(bossEnc, storeKey, '自我驗證失敗：店內鑰匙竟然能解開老闆版');
}

fs.writeFileSync(bossPath, bossEnc);
fs.writeFileSync(staffPath, staffEnc);
if(useStore) fs.writeFileSync(storePath, storeEnc);
fs.writeFileSync(metaPath, JSON.stringify({ format: FORMAT, sha256: sha, rows: data.rows.length, cats: data.cats.length, updatedAt: new Date().toISOString() }, null, 1) + '\n');
console.log('已寫入 data.boss.enc / data.staff.enc / ' + (useStore ? 'data.store.enc / ' : '') + 'data.meta.json（' + data.rows.length + ' 筆商品）');
console.log('CHANGED');
