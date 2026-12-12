// Discord 橋接的純邏輯：准入、會話鍵、@ 判斷、提問／審批配對、分條。
//
// 這裡刻意不 import discord.js 或網路程式碼：這些判斷是安全邊界（誰能講話、誰能審批），
// 必須能在沒有 Discord、沒有 DSH 的環境下單獨測（scripts/test-discord-bridge.mjs）。
// 副作用只有讀寫 sessions 檔，集中在檔案最下面。
import fs from 'node:fs';
import path from 'node:path';
import { splitForCharLimit } from '../md-to-plain.js';
import { normalizeCeobeConfig } from './discord-ceobe.mjs';
import { normalizeSandboxConfig } from './discord-sandbox.mjs';

/** Discord 一則訊息的上限。 */
export const DISCORD_MAX_CHARS = 2000;

/** 政治開放版人格的 preset id；只有 openPoliticsChannels 列出的頻道會用到。 */
export const OPEN_POLITICS_PRESET = 'dc-chat-open';

/**
 * 邀請連結帶的 scope。`applications.commands` 不能省：少了它 slash command 不會註冊。
 */
export const INVITE_SCOPES = Object.freeze(['bot', 'applications.commands']);

/**
 * 邀請連結的權限：只列目前橋接真的會用到的能力（最小權限）。
 *
 * 不含 Administrator / Manage Guild / Manage Messages：
 * 這些目前都用不到。AttachFiles 是畫圖用的（`send_image` 要把生圖上傳到頻道），
 * SendVoiceMessages 是 `send_voice` 用的；沒有它們就會在送出時被 Discord 拒絕。bit 值與 discord.js 的 PermissionFlagsBits 一致，
 * scripts/test-discord-bridge.mjs 會對賬。
 */
export const INVITE_PERMISSIONS = Object.freeze([
  { key: 'ViewChannel', label: '查看頻道', bit: 1n << 10n },
  { key: 'SendMessages', label: '傳送訊息', bit: 1n << 11n },
  { key: 'EmbedLinks', label: '嵌入連結', bit: 1n << 14n },
  { key: 'SendMessagesInThreads', label: '在討論串傳送訊息', bit: 1n << 38n },
  { key: 'ReadMessageHistory', label: '讀取訊息歷史', bit: 1n << 16n },
  { key: 'AddReactions', label: '新增反應', bit: 1n << 6n },
  { key: 'UseExternalEmojis', label: '使用外部表情', bit: 1n << 18n },
  { key: 'SendPolls', label: '建立投票', bit: 1n << 49n },
  { key: 'AttachFiles', label: '附加檔案', bit: 1n << 15n },
  { key: 'SendVoiceMessages', label: '傳送語音訊息', bit: 1n << 46n },
]);

export function invitePermissionsBitfield() {
  return INVITE_PERMISSIONS.reduce((sum, permission) => sum | permission.bit, 0n);
}

/** 產生 bot 邀請連結；clientId 一定要是數字字串，避免把錯的 ID 貼出去。 */
export function buildInviteUrl(clientId) {
  const id = String(clientId ?? '').trim();
  if (!/^\d{5,25}$/.test(id)) throw new TypeError('clientId 必須是數字字串');
  const params = new URLSearchParams({
    client_id: id,
    permissions: invitePermissionsBitfield().toString(),
    scope: INVITE_SCOPES.join(' '),
  });
  return `https://discord.com/oauth2/authorize?${params.toString()}`;
}

/** `/console` 的連結按鈕：DSH 後台，加上帶 token 的 bridge 控制台（控制台關閉就不列）。 */
export function adminLinks({ dshBaseUrl, console: panel, consoleToken }) {
  const links = [{ label: 'DSH 後台', url: dshBaseUrl }];
  if (panel.enabled) {
    const host = panel.host.includes(':') ? `[${panel.host}]` : panel.host;
    links.push({ label: 'Bridge 控制台', url: `http://${host}:${panel.port}/?token=${encodeURIComponent(consoleToken)}` });
  }
  return links;
}

const APPROVE_WORDS = new Set(['通過', '通过', '同意', '允許', '允许', '批准', 'yes', 'y', 'approve', 'ok']);
const REJECT_WORDS = new Set(['拒絕', '拒绝', '不同意', '不允許', '不允许', '駁回', '驳回', 'no', 'n', 'reject', 'deny']);

/**
 * 把 config.json 的 discord 段收斂成固定形狀。
 *
 * 型別錯誤直接拋：這是使用者手寫的檔案，寫錯就該在啟動時大聲失敗，而不是套預設值
 * 把白名單悄悄變成空的（或更糟：全部放行）。
 */
export function normalizeDiscordConfig(raw) {
  const src = raw ?? {};
  if (typeof src !== 'object' || Array.isArray(src)) throw new TypeError('config.json 的 discord 段必須是物件');

  const clamp = (value, fallback, min, max) => {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
  };
  const text = (value, fallback) => (typeof value === 'string' && value.trim() ? value.trim() : fallback);
  // 小數用的 clamp：Math.round 會把 0.15 變成 0、0.6 變成 1。
  const clampFloat = (value, fallback, min, max) => {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  };

  // Base 模型沒有預設聲音：refAudio 沒填就會每次亂抽。設定錯誤在啟動時就擋，不要等到第一次 send_voice。
  const ttsModel = text(src.tts?.model, 'mlx-community/Qwen3-TTS-12Hz-1.7B-VoiceDesign-bf16');
  const ttsRefAudio = text(src.tts?.refAudio, '');
  const ttsRefText = text(src.tts?.refText, '');
  if (ttsRefText && !ttsRefAudio) throw new Error('discord.tts.refText 有值但 refAudio 是空的');
  if (ttsRefAudio) {
    if (!ttsRefText) throw new Error('discord.tts.refAudio 有值但 refText 是空的');
    if (!ttsRefAudio.startsWith('/')) {
      throw new Error('discord.tts.refAudio 要填 TTS 主機上的絕對路徑（以 / 開頭）');
    }
  } else if (/-base(-|$)/i.test(ttsModel)) {
    throw new Error('discord.tts.model 是 Base 模型但沒有 refAudio：Base 沒有預設聲音，每次呼叫會亂抽');
  }
  if (src.stt?.enabled === true && !(src.stt?.baseUrl || src.tts?.baseUrl)) {
    throw new Error('discord.stt.enabled 需要 stt.baseUrl 或 tts.baseUrl');
  }
  if (src.stt?.baseUrl) httpBaseUrl(src.stt.baseUrl, 'discord.stt.baseUrl');

  // Jev 自動分流：預設關閉（fork 不一定有 Command Code 訂閱），四段模式見 docs/guides/DISCORD.md。
  // 門檻只收 0～1 的數字：null／字串／超出範圍一律回預設，不能 clamp 成 0 或 1（auto 會全收或全拒）。
  const ratio = (value, fallback) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
    ? value
    : fallback);
  const JEV_MODES = new Set(['off', 'shadow', 'reject', 'auto']);
  const jevMode = JEV_MODES.has(src.slang?.jev?.mode) ? src.slang.jev.mode : 'off';
  const jevConfirmAt = ratio(src.slang?.jev?.confirmAt, 0.9);
  const jevRejectBelow = ratio(src.slang?.jev?.rejectBelow, 0.05);
  // auto 模式沒有重疊的空間：門檻相等或顛倒等於每個候選都會被自動處理。
  if (jevMode === 'auto' && jevConfirmAt <= jevRejectBelow) {
    throw new Error('discord.slang.jev：auto 模式的 confirmAt 必須高於 rejectBelow，否則沒有留給人工的區間');
  }

  return {
    token: typeof src.token === 'string' ? src.token.trim() : '',
    agentPreset: text(src.agentPreset, 'dc-chat'),
    workspaceTitle: text(src.workspaceTitle, 'Discord 聊天'),
    ownerIds: idList(src.ownerIds, 'discord.ownerIds'),
    allow: {
      guilds: idList(src.allow?.guilds, 'discord.allow.guilds'),
      channels: idList(src.allow?.channels, 'discord.allow.channels'),
      users: idList(src.allow?.users, 'discord.allow.users'),
    },
    deny: {
      guilds: idList(src.deny?.guilds, 'discord.deny.guilds'),
      channels: idList(src.deny?.channels, 'discord.deny.channels'),
      users: idList(src.deny?.users, 'discord.deny.users'),
      // 自己用 /blacklist 退出的名單：訊息只當背景，@bot 或回覆 bot 才照常處理。
      self: idList(src.deny?.self, 'discord.deny.self'),
    },
    allowAllWhenEmpty: src.allowAllWhenEmpty === true,
    requireMentionInGuild: src.requireMentionInGuild !== false,
    // 單頻道覆寫：{ "頻道ID": true } = 只能 @bot；false = 自由參與；沒列出的頻道跟 guild 預設。
    requireMentionInChannel: booleanMap(src.requireMentionInChannel, 'discord.requireMentionInChannel'),
    // 不限制發言頻率的頻道：這裡是大家來找 bot 聊天的地方，沒叫它也可以接。
    chattyChannels: idList(src.chattyChannels, 'discord.chattyChannels'),
    // 使用政治開放版人格（dc-chat-open）的頻道；私聊不套用。
    openPoliticsChannels: idList(src.openPoliticsChannels, 'discord.openPoliticsChannels'),
    messageContentIntent: src.messageContentIntent !== false,
    ackMessage: typeof src.ackMessage === 'string' ? src.ackMessage : '',
    maxMessageChars: clamp(src.maxMessageChars, DISCORD_MAX_CHARS, 200, DISCORD_MAX_CHARS),
    questionTimeoutMs: clamp(src.questionTimeoutMs, 5 * 60 * 1000, 10_000, 60 * 60 * 1000),
    // 下限 4 萬：system prompt 加工具定義就三萬多 token，門檻再低就壓不下去，變成每輪都壓一次。
    autoCompactTokens: src.autoCompactTokens === 0 ? 0 : clamp(src.autoCompactTokens, 80_000, 40_000, 1_000_000),
    // 模型多久沒吐出第一個 token 就取消這一輪；0 = 關閉。工具已經開始跑就不受這個限制。
    ttftTimeoutMs: src.ttftTimeoutMs === 0 ? 0 : clamp(src.ttftTimeoutMs, 30_000, 5_000, 120_000),
    typing: src.typing !== false,
    sendDelayMs: clamp(src.sendDelayMs, 300, 0, 5000),
    sessionDir: typeof src.sessionDir === 'string' ? src.sessionDir.trim() : '',
    console: {
      enabled: src.console?.enabled !== false,
      // 預設只綁 loopback；要從別台開就填 LAN IP（或 0.0.0.0）。token 永遠是必須的。
      host: consoleHost(src.console?.host),
      port: clamp(src.console?.port, 3110, 1024, 65535),
      token: typeof src.console?.token === 'string' ? src.console.token.trim() : '',
    },
    media: {
      // 附件（圖片與影片）轉發。關掉就只送文字。
      enabled: src.media?.enabled !== false,
      // 下載上限：超過就不抓（避免一條訊息拖垮橋接）。
      // 預設 20MB：Discord 免費帳號 2026-08 起從 10MB 調到 20MB；boost 伺服器可以傳更大，要收再往上開。
      maxBytes: clamp(src.media?.maxBytes, 20 * 1024 * 1024, 64 * 1024, 64 * 1024 * 1024),
      // 送進模型前的單張上限；超過就本地縮圖（ffmpeg）。
      maxModelBytes: clamp(src.media?.maxModelBytes, 1024 * 1024, 128 * 1024, 3 * 1024 * 1024),
      // 縮圖後的長邊上限。256~2048 是 normalizeImageForModel 的硬範圍。
      maxLongEdge: clamp(src.media?.maxLongEdge, 1280, 256, 2048),
      maxCount: clamp(src.media?.maxCount, 4, 1, 8),
      timeoutMs: clamp(src.media?.timeoutMs, 25_000, 2000, 60_000),
      // 影片只抽前面這麼多秒的畫面：後面再多也只是白解碼。6 格最多蓋住 120 秒（fps 下限）。
      maxVideoSeconds: clamp(src.media?.maxVideoSeconds, 60, 5, 120),
    },
    tts: {
      // 語音回覆：模型呼叫 send_voice 才合成，不是每則自動轉語音。預設關閉（要連後端）。
      enabled: src.tts?.enabled === true,
      baseUrl: httpBaseUrl(src.tts?.baseUrl, 'discord.tts.baseUrl'),
      model: ttsModel,
      // VoiceDesign 沒給口音時會隨機挑到粵語腔；每次合成都在 instruct 後面補這段。
      // 留空字串 = 不補，只有完全沒填才用預設值。
      accent: typeof src.tts?.accent === 'string' ? src.tts.accent.trim() : '標準台灣華語，咬字清楚，不要用粵語',
      // Base 模型的聲音複製：參考音檔在 TTS 主機上的路徑，加上那段話的逐字稿。
      // 兩個都填才會啟用；啟用時 instruct／accent／voice 都不送。
      refAudio: ttsRefAudio,
      refText: ttsRefText,
      timeoutMs: clamp(src.tts?.timeoutMs, 60_000, 5000, 90_000),
      maxChars: clamp(src.tts?.maxChars, 150, 1, 1000),
      // 同一頻道兩則語音的最短間隔；0 = 不限制。
      cooldownSec: clamp(src.tts?.cooldownSec, 30, 0, 3600),
      maxPerTurn: clamp(src.tts?.maxPerTurn, 1, 1, 5),
      // 留空 = 全部頻道；有值 = 只開這些頻道。
      channels: idList(src.tts?.channels, 'discord.tts.channels'),
    },
    stt: {
      // 語音／影音轉文字。預設關閉：要把音檔送到 Mac mini 的 mlx_audio。
      // baseUrl 留空沿用 tts.baseUrl（同一台、同一個 8100）；這裡保留空字串，
      // 避免控制台存檔時把解析後的網址寫死，之後改 tts.baseUrl 反而不同步。
      enabled: src.stt?.enabled === true,
      baseUrl: typeof src.stt?.baseUrl === 'string' ? src.stt.baseUrl.trim() : '',
      model: text(src.stt?.model, 'mlx-community/Qwen3-ASR-1.7B-8bit'),
      // 單一媒體最長轉錄秒數；再長只取前段（YouTube）或直接拒絕（SNS，橋接不轉檔）。
      maxMediaSeconds: clamp(src.stt?.maxMediaSeconds, 1200, 30, 3600),
    },
    // 選用：Cloudflare Worker + R2 的 PRTS 圖片快取。留空就直連。
    prts: {
      proxyUrl: typeof src.prts?.proxyUrl === 'string' ? src.prts.proxyUrl.trim() : '',
      proxyToken: typeof src.prts?.proxyToken === 'string' ? src.prts.proxyToken.trim() : '',
    },
    videoLinks: {
      // 群友貼 YouTube 這類連結時，view_message 用 yt-dlp 取直連網址再抽格。預設關閉：
      // 多一支外部程式、一次外部請求，而且 yt-dlp 沒更新就會整條失效。
      enabled: src.videoLinks?.enabled === true,
      ytDlpPath: typeof src.videoLinks?.ytDlpPath === 'string' ? src.videoLinks.ytDlpPath.trim() : '',
    },
    context: {
      // 被 @／回覆時，抓最近幾則頻道訊息一起送進 prompt（Read Message History 權限）。
      enabled: src.context?.enabled !== false,
      messages: clamp(src.context?.messages, 12, 0, 50),
      maxChars: clamp(src.context?.maxChars, 3000, 0, 12000),
    },
    batch: {
      // 同一會話的訊息先等一下再合成一批送出，一批只開一個模型回合。
      // 20 秒：分句對話常常隔好幾秒才補下一句，等太短會只看到半句。
      debounceMs: clamp(src.batch?.debounceMs, 20_000, 500, 30_000),
      // 一定有人叫 bot 的訊息會用較短的等待（見 discord-batch.mjs 的 urgentMs），這裡只管閒聊能累積多久。
      maxWaitMs: clamp(src.batch?.maxWaitMs, 30_000, 1000, 120_000),
      maxMessages: clamp(src.batch?.maxMessages, 20, 1, 50),
    },
    security: {
      // 模型回覆若含本機路徑／憑證特徵或已知令牌，整條攔掉不送。
      blockSensitive: src.security?.blockSensitive !== false,
    },
    queue: {
      // DSH 連不上時的記憶體佇列（重啟會消失）。
      max: clamp(src.queue?.max, 50, 1, 200),
      retryMs: clamp(src.queue?.retryMs, 10_000, 2000, 60_000),
    },
    emoji: {
      // 每伺服器一份自訂表情目錄（scripts/build-discord-emojis.mjs 產生）。
      enabled: src.emoji?.enabled !== false,
      dir: typeof src.emoji?.dir === 'string' ? src.emoji.dir.trim() : '',
      maxCandidates: clamp(src.emoji?.maxCandidates, 12, 3, 30),
      maxChars: clamp(src.emoji?.maxChars, 600, 100, 3000),
    },
    memes: {
      // 梗圖庫：模型把頻道裡的圖存成 128～256px 的小圖，再用 send_image 的 meme:<名稱> 送出。
      // 所有伺服器共用同一個庫；預設開，沒有外部成本，要關就設 enabled:false。
      enabled: src.memes?.enabled !== false,
      max: clamp(src.memes?.max, 8, 0, 20),
    },
    reactions: {
      // 沒被 @ 的頻道訊息，偶爾加一個 reaction（不廢話）。
      enabled: src.reactions?.enabled === true,
      probability: clampFloat(src.reactions?.probability, 0.15, 0, 1),
      cooldownMs: clamp(src.reactions?.cooldownMs, 10 * 60_000, 10_000, 6 * 3600_000),
      maxPerHour: clamp(src.reactions?.maxPerHour, 10, 1, 100),
      minKeywordScore: clamp(src.reactions?.minKeywordScore, 2, 1, 10),
    },
    memory: {
      // 群友記憶：模型用 remember_user 記下的事。預設關閉（會保存關於使用者的文字）。
      enabled: src.memory?.enabled === true,
      // 側寫：每天用背景會話把事實歸納成一句。預設關閉（多一次模型呼叫）。
      profiles: src.memory?.profiles === true,
      maxFacts: clamp(src.memory?.maxFacts, 20, 5, 50),
      maxChars: clamp(src.memory?.maxChars, 800, 200, 3000),
    },
    notes: {
      // 頻道事件筆記：預設關閉（會保存頻道文字；自動摘要還會另外花 token）。
      enabled: src.notes?.enabled === true,
      injectMax: clamp(src.notes?.injectMax, 8, 1, 20),
      maxChars: clamp(src.notes?.maxChars, 600, 100, 3000),
      dailySummary: {
        enabled: src.notes?.dailySummary?.enabled === true,
        hour: clamp(src.notes?.dailySummary?.hour, 4, 0, 23),
      },
    },
    knowledge: {
      // 群知識：群友提供的設定與規則；候選要管理員確認。預設關閉（會保存並注入頻道文字）。
      enabled: src.knowledge?.enabled === true,
      // 預設要放得下一條 2000 字的知識（含標頭），否則長設定會被截成一行。
      maxChars: clamp(src.knowledge?.maxChars, 2500, 300, 4000),
      toolMaxChars: clamp(src.knowledge?.toolMaxChars, 3000, 300, 6000),
    },
    historyArchive: (() => {
      const raw = src.historyArchive ?? {};
      const enabled = raw.enabled === true;
      const embedUrl = text(raw.embedUrl, '').replace(/\/+$/, '');
      // 開了才檢查：沒開的人不該被這裡擋住啟動。
      if (enabled && !embedUrl) throw new Error('discord.historyArchive.enabled 需要一起填 embedUrl（oMLX 的 /v1）');
      return {
        // 歷史歸檔：訊息 embed 後存進 Qdrant。預設關閉（外部服務、會保存頻道文字）。
        enabled,
        baseUrl: text(raw.baseUrl, 'http://127.0.0.1:6333').replace(/\/+$/, ''),
        embedUrl,
        embedModel: text(raw.embedModel, 'bge-m3-mlx-fp16'),
        apiKey: typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '',
        collection: text(raw.collection, 'dc_history'),
        retentionDays: clamp(raw.retentionDays, 360, 1, 3650),
        flushMs: clamp(raw.flushMs, 60_000, 15_000, 900_000),
        batch: clamp(raw.batch, 32, 1, 256),
      };
    })(),
    followup: {
      // 回訪：模型自己排「N 分鐘後回來看」。預設關閉（時間到了會多一個模型回合）。
      enabled: src.followup?.enabled === true,
    },
    ceobe: normalizeCeobeConfig(src.ceobe),
    sandbox: normalizeSandboxConfig(src.sandbox),
    trade: normalizeTradeConfig(src.trade),
    slang: {
      // 黑話學習：從允許的頻道收集語料，學習會話產生候選，人工確認後才注入。
      // 預設關閉：會把頻道文字送去模型（成本 + 隱私），要開再開。
      enabled: src.slang?.enabled === true,
      extractMinMessages: clamp(src.slang?.extractMinMessages, 20, 5, 200),
      extractCooldownMs: clamp(src.slang?.extractCooldownMs, 10 * 60_000, 60_000, 6 * 3600_000),
      maxPerDay: clamp(src.slang?.maxPerDay, 40, 1, 500),
      injectMax: clamp(src.slang?.injectMax, 8, 1, 30),
      maxChars: clamp(src.slang?.maxChars, 1500, 200, 4000),
      maxCandidates: clamp(src.slang?.maxCandidates, 200, 10, 2000),
      learnerPreset: text(src.slang?.learnerPreset, 'dc-learner'),
      timeoutMs: clamp(src.slang?.timeoutMs, 90_000, 15_000, 300_000),
      jev: {
        mode: jevMode,
        confirmAt: jevConfirmAt,
        rejectBelow: jevRejectBelow,
      },
    },
  };
}

/**
 * 外部 HTTP 服務的位址（例如 TTS 後端）。
 * 空白 = 沒設定；非 http(s) 直接拋，避免把 script:／file: 帶進 fetch。
 */
function httpBaseUrl(value, label) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string') throw new TypeError(`${label} 必須是字串`);
  const raw = value.trim().replace(/\/+$/, '');
  if (!raw) return '';
  let url;
  try { url = new URL(raw); } catch { throw new TypeError(`${label} 不是合法網址：${value}`); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new TypeError(`${label} 只能是 http(s)：${value}`);
  return raw;
}

/** 控制台綁定位址：只擋空白/超長；IP 或 hostname 都交給 listen() 解析。 */
function consoleHost(value) {
  if (value === undefined || value === null || value === '') return '127.0.0.1';
  if (typeof value !== 'string') throw new TypeError('discord.console.host 必須是字串');
  const host = value.trim();
  if (!host || host.length > 255 || /\s/.test(host)) throw new TypeError('discord.console.host 不是合法位址');
  return host;
}

/**
 * 模擬股票設定。
 *
 * 交易參數寫錯就拋，不默默套預設值：費率或起始資金錯一次，整批帳都會算錯。
 * 第一版只做台股，所以 bot.market 只收 TW；US／alternate 是第二階段。
 */
function normalizeTradeConfig(raw) {
  const src = raw ?? {};
  if (typeof src !== 'object' || Array.isArray(src)) throw new TypeError('config.json 的 discord.trade 必須是物件');
  const strict = (value, fallback, label, { min = 0, max = Number.MAX_SAFE_INTEGER, integer = false } = {}) => {
    if (value === undefined || value === null) return fallback;
    const number = Number(value);
    if (!Number.isFinite(number) || number < min || number > max || (integer && !Number.isInteger(number))) {
      throw new TypeError(`${label} 必須是 ${min}~${max} 的${integer ? '整數' : '數字'}：${JSON.stringify(value)}`);
    }
    return number;
  };
  const hhmm = (value, fallback, label) => {
    if (value === undefined || value === null || value === '') return fallback;
    if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value.trim())) {
      throw new TypeError(`${label} 必須是 HH:MM：${JSON.stringify(value)}`);
    }
    return value.trim();
  };
  for (const [label, value] of [['fees', src.fees], ['bot', src.bot], ['settlement', src.settlement], ['fx', src.fx]]) {
    if (value !== undefined && value !== null && (typeof value !== 'object' || Array.isArray(value))) {
      throw new TypeError(`config.json 的 discord.trade.${label} 必須是物件`);
    }
  }
  const fees = src.fees ?? {};
  const bot = src.bot ?? {};
  const settlement = src.settlement ?? {};
  const announceChannelId = typeof bot.announceChannelId === 'string' ? bot.announceChannelId.trim() : '';
  if (announceChannelId && !/^\d{5,25}$/.test(announceChannelId)) {
    throw new TypeError(`discord.trade.bot.announceChannelId 必須是 Discord 頻道 ID：${JSON.stringify(announceChannelId)}`);
  }
  const botMarket = typeof bot.market === 'string' && bot.market.trim() ? bot.market.trim() : 'TW';
  if (botMarket !== 'TW') {
    throw new TypeError(`discord.trade.bot.market 第一版只支援 TW（US／alternate 是第二階段）：${JSON.stringify(botMarket)}`);
  }
  return {
    enabled: src.enabled === true,
    allowedGuilds: idList(src.allowedGuilds, 'discord.trade.allowedGuilds'),
    allowedChannels: idList(src.allowedChannels, 'discord.trade.allowedChannels'),
    extraHolidays: dateList(src.extraHolidays, 'discord.trade.extraHolidays'),
    startingCash: strict(src.startingCash, 1_000_000, 'discord.trade.startingCash', { min: 1_000, max: 1_000_000_000 }),
    maxOrderPct: strict(src.maxOrderPct, 30, 'discord.trade.maxOrderPct', { min: 1, max: 100 }),
    reserveBufferPct: strict(src.reserveBufferPct, 5, 'discord.trade.reserveBufferPct', { min: 0, max: 100 }),
    fees: {
      twFeeRate: strict(fees.twFeeRate, 0.001425, 'discord.trade.fees.twFeeRate', { min: 0, max: 0.1 }),
      twTaxRate: strict(fees.twTaxRate, 0.003, 'discord.trade.fees.twTaxRate', { min: 0, max: 0.1 }),
      twEtfTaxRate: strict(fees.twEtfTaxRate, 0.001, 'discord.trade.fees.twEtfTaxRate', { min: 0, max: 0.1 }),
      minFee: strict(fees.minFee, 0, 'discord.trade.fees.minFee', { min: 0, max: 10_000 }),
    },
    slippageRate: strict(src.slippageRate, 0, 'discord.trade.slippageRate', { min: 0, max: 0.1 }),
    fx: {
      source: typeof src.fx?.source === 'string' ? src.fx.source.trim() : 'daily',
      spreadRate: strict(src.fx?.spreadRate, 0.001, 'discord.trade.fx.spreadRate', { min: 0, max: 0.1 }),
    },
    settlement: {
      twCheckMinutes: strict(settlement.twCheckMinutes, 10, 'discord.trade.settlement.twCheckMinutes', { min: 1, max: 120, integer: true }),
      twSettleAfter: hhmm(settlement.twSettleAfter, '19:00', 'discord.trade.settlement.twSettleAfter'),
    },
    bot: {
      enabled: bot.enabled === true,
      market: botMarket,
      announceChannelId,
      preset: typeof bot.preset === 'string' && bot.preset.trim() ? bot.preset.trim() : 'dc-trader',
      maxTurnsPerDay: strict(bot.maxTurnsPerDay, 1, 'discord.trade.bot.maxTurnsPerDay', { min: 1, max: 24, integer: true }),
      maxTradesPerDay: strict(bot.maxTradesPerDay, 1, 'discord.trade.bot.maxTradesPerDay', { min: 1, max: 24, integer: true }),
      minIntervalMin: strict(bot.minIntervalMin, 60, 'discord.trade.bot.minIntervalMin', { min: 1, max: 1440, integer: true }),
      maxOutputTokens: strict(bot.maxOutputTokens, 500, 'discord.trade.bot.maxOutputTokens', { min: 100, max: 10_000, integer: true }),
      maxTokensPerDay: strict(bot.maxTokensPerDay, 20_000, 'discord.trade.bot.maxTokensPerDay', { min: 1_000, max: 10_000_000, integer: true }),
      maxWebSearchesPerTurn: strict(bot.maxWebSearchesPerTurn, 3, 'discord.trade.bot.maxWebSearchesPerTurn', { min: 0, max: 5, integer: true }),
      maxWebFetchesPerTurn: strict(bot.maxWebFetchesPerTurn, 2, 'discord.trade.bot.maxWebFetchesPerTurn', { min: 0, max: 10, integer: true }),
      review: {
        enabled: bot.review?.enabled !== false,
        after: hhmm(bot.review?.after, '19:10', 'discord.trade.bot.review.after'),
      },
    },
  };
}

/**
 * Discord ID 清單。
 *
 * 只收字串：snowflake 是 19 位數字，超過 Number.MAX_SAFE_INTEGER，寫成 JSON 數字在
 * JSON.parse 就已經掉精度了 —— 那時再轉字串只會得到一個錯的 ID，而且錯得很安靜。
 */
function idList(value, label) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new TypeError(`${label} 必須是陣列`);
  return value.map((item) => {
    if (typeof item !== 'string') {
      throw new TypeError(`${label} 的每一項都必須是字串（Discord ID 寫成數字會掉精度）：${JSON.stringify(item)}`);
    }
    const id = item.trim();
    if (!/^\d{5,25}$/.test(id)) throw new TypeError(`${label} 含非法 Discord ID：${JSON.stringify(item)}`);
    return id;
  });
}

/** config 的額外休市日：YYYY-MM-DD，颱風或臨時停市用。 */
function dateList(value, label) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new TypeError(`${label} 必須是陣列`);
  return value.map((item) => {
    if (typeof item !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(item.trim())) {
      throw new TypeError(`${label} 的每一項都必須是 YYYY-MM-DD 字串：${JSON.stringify(item)}`);
    }
    const text = item.trim();
    const date = new Date(`${text}T00:00:00Z`);
    if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== text) {
      throw new TypeError(`${label} 含不存在的日期：${JSON.stringify(item)}`);
    }
    return text;
  });
}

/**
 * 供應商金鑰在 DSH credentials 裡的 ref。控制台只認這裡列出的兩個：
 * `.credentials.yaml` 還放了 DSH 的登入簽名密鑰，不能讓它變成可寫入的任意 ref。
 */
export const PROVIDER_KEY_REFS = Object.freeze({
  'opencode-go': 'OPENCODE_GO_API_KEY',
  commandcode: 'COMMANDCODE_API_KEY',
});

export function normalizeEffort(value, fallback = 'max') {
  return typeof value === 'string' ? value.trim() : fallback;
}

/**
 * 橋接存的 hedge 設定（`config.json` 的 `dsh.hedge`）。
 * DSH 的 `llm-hedge` 命名空間只是即時層；橋接啟動與每次重連都會把這份推回去，
 * 所以 DSH 重啟不會把控制台改過的設定洗掉。
 */
export function normalizeHedgeConfig(raw, { ttftTimeoutMs } = {}) {
  const src = raw ?? {};
  if (typeof src !== 'object' || Array.isArray(src)) throw new TypeError('config.json 的 dsh.hedge 必須是物件');
  const text = (value, fallback) => (typeof value === 'string' && value.trim() ? value.trim() : fallback);
  const n = Number(src.afterMs);
  const afterMs = Number.isFinite(n) ? Math.min(115_000, Math.max(3_000, Math.round(n))) : 12_000;
  const hedge = {
    enabled: src.enabled === true,
    afterMs,
    primaryProvider: text(src.primaryProvider, 'commandcode'),
    primaryModel: text(src.primaryModel, 'deepseek/deepseek-v4.1-flash'),
    primaryEffort: typeof src.primaryEffort === 'string' ? src.primaryEffort.trim() : '',
    fallbackProvider: text(src.fallbackProvider, 'opencode-go'),
    fallbackModel: text(src.fallbackModel, 'deepseek-v4.1-flash'),
    fallbackEffort: typeof src.fallbackEffort === 'string' ? src.fallbackEffort.trim() : '',
  };
  const hard = Number(ttftTimeoutMs);
  if (hedge.enabled && Number.isFinite(hard) && hard > 0 && hedge.afterMs > hard - 5_000) {
    throw new Error(`dsh.hedge.afterMs 必須比 discord.ttftTimeoutMs 少 5000 以上（${hedge.afterMs} / ${hard}）`);
  }
  if (hard === 0 && hedge.enabled) throw new Error('dsh.hedge：ttftTimeoutMs = 0 時不能開啟備援');
  return hedge;
}

/** 把 DSH `models/catalog`（0.3.0）／`session/modelCatalog`（0.2.x）的原始目錄縮成控制台要的形狀。 */
export function catalogView(raw) {
  return {
    ok: true,
    routableProviders: (raw?.routableProviders ?? []).map(String),
    failures: (raw?.failures ?? []).map((failure) => ({
      id: String(failure.id ?? ''),
      name: String(failure.name ?? failure.id ?? ''),
      message: String(failure.message ?? ''),
    })),
    groups: (raw?.groups ?? []).map((group) => ({
      id: String(group.id ?? ''),
      name: String(group.name ?? group.id ?? ''),
      models: (group.models ?? []).map((model) => ({
        id: String(model.id ?? ''),
        name: String(model.name ?? model.id ?? ''),
        description: typeof model.description === 'string' ? model.description : '',
        efforts: (model.reasoning?.efforts ?? []).map((effort) => String(effort.id ?? '')).filter(Boolean),
        defaultEffort: typeof model.reasoning?.defaultEffort === 'string' ? model.reasoning.defaultEffort : '',
      })),
    })),
  };
}

/** 控制台存檔前先確認 provider/model/effort 真的在目錄裡，免得改完下一輪才失敗。 */
export function validateModelChoice(catalog, choice) {
  if (!catalog?.ok) throw new Error('讀不到 DSH 模型目錄，無法驗證');
  const provider = String(choice?.provider ?? '').trim();
  const model = String(choice?.model ?? '').trim();
  const reasoningEffort = String(choice?.reasoningEffort ?? '').trim();
  if (!(catalog.routableProviders ?? []).includes(provider)) {
    throw new Error(`provider ${provider || '(空白)'} 目前無法使用`);
  }
  const entry = (catalog.groups ?? [])
    .find((group) => group.id === provider)?.models
    ?.find((item) => item.id === model);
  if (!entry) throw new Error(`${provider} 沒有模型 ${model || '(空白)'}`);
  const efforts = entry.efforts ?? [];
  const effortOk = efforts.length === 0 ? reasoningEffort === '' : efforts.includes(reasoningEffort);
  if (!effortOk) throw new Error(`${provider}/${model} 的思考強度 ${reasoningEffort || '(空白)'} 不在清單裡`);
  return { provider, model, reasoningEffort };
}

/** 金鑰表單只送 provider 與動作；ref 由伺服器對白名單，錯誤訊息不能帶出金鑰值。 */
export function parseKeyAction(body) {
  const provider = String(body?.provider ?? '').trim();
  const ref = PROVIDER_KEY_REFS[provider];
  if (!ref) throw new Error('provider 必須是 opencode-go 或 commandcode');
  if (body?.action === 'clear') return { provider, ref, action: 'clear' };
  if (body?.action !== 'set') throw new Error('action 必須是 set 或 clear');
  const value = typeof body?.value === 'string' ? body.value.trim() : '';
  if (!value) throw new Error('新的 API Key 是空的');
  if (!/^[\x21-\x7e]{1,512}$/.test(value)) throw new Error('API Key 只能含可視 ASCII 字元，長度 1~512');
  return { provider, ref, action: 'set', value };
}

function booleanMap(value, label) {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`${label} 必須是物件：{ "頻道ID": true|false }`);
  }
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    const id = String(key).trim();
    if (!/^\d{5,25}$/.test(id)) throw new TypeError(`${label} 的 key 必須是 Discord 頻道 ID：${JSON.stringify(key)}`);
    if (typeof item !== 'boolean') throw new TypeError(`${label}.${id} 必須是 true 或 false`);
    out[id] = item;
  }
  return out;
}

/**
 * 這個頻道要不要 @bot 才處理：單頻道設定優先，沒設定才跟 guild 預設。
 * 沒開 Message Content 意圖時 Discord 根本收不到沒 @ 的內容，一律強制 true。
 */
export function requireMentionForChannel(cfg, channelId) {
  if (!cfg?.messageContentIntent) return true;
  const override = cfg?.requireMentionInChannel?.[String(channelId ?? '')];
  return typeof override === 'boolean' ? override : cfg?.requireMentionInGuild !== false;
}

/**
 * 這個頻道是不是「來找 bot 聊天」的頻道：不看發言比例，沒 ★ 也可以接。
 * 只影響提示詞，不影響准入；名單在 config.json 的 discord.chattyChannels。
 */
export function isChattyChannel(cfg, channelId) {
  return Boolean(cfg?.chattyChannels?.includes(String(channelId ?? '')));
}

/**
 * 這個會話 key 要用哪個 preset：只有 `ch:<頻道ID>` 在 openPoliticsChannels 裡才換成政治開放版。
 * 私聊、背景會話與沒列出的頻道都照 agentPreset。
 */
export function presetForChannelKey(cfg, key) {
  const text = String(key ?? '');
  const channelId = text.startsWith('ch:') ? text.slice(3) : '';
  const open = channelId && cfg?.openPoliticsChannels?.includes(channelId);
  return open ? OPEN_POLITICS_PRESET : (cfg?.agentPreset || 'dc-chat');
}

/**
 * 會話鍵。伺服器頻道與討論串都用 channel id；私聊用對方的 user id。
 * 全程字串，不經 Number()。
 */
export function conversationKeyFor({ guildId, channelId, userId }) {
  if (guildId) {
    if (!channelId) throw new TypeError('伺服器訊息缺少 channelId');
    return `ch:${String(channelId)}`;
  }
  if (!userId) throw new TypeError('私聊訊息缺少 userId');
  return `dm:${String(userId)}`;
}

/** DSH 會話標題。用固定格式鎖住標題，DSH 才不會拿第一則 prompt 叫模型生摘要；名字查不到就用 ID。 */
export function sessionTitleFor(key, { guildName, channelName, userName } = {}) {
  const id = key.slice(key.indexOf(':') + 1);
  if (key.startsWith('dm:')) return `Discord 私聊｜${userName || id}`;
  return `Discord #${channelName || id}${guildName ? `｜${guildName}` : ''}`;
}

/** 控制台「會話」欄的顯示名稱：跟頻道風格一樣用頻道 + 伺服器，不直接顯示 ID。 */
export function sessionLabelFor(key, { guildName, channelName, userName } = {}) {
  if (String(key).startsWith('dm:')) return `私聊${userName ? ` · ${userName}` : ''}`;
  if (!String(key).startsWith('ch:')) return String(key);
  const name = channelName ? `#${channelName}` : '頻道（找不到名稱）';
  return guildName ? `${name} · ${guildName}` : name;
}

/**
 * 這則訊息所在的會話是否被允許。
 *
 * 伺服器頻道：guild 或 channel 命中白名單才放行；`allow.users` 不授權頻道
 * （否則「允許某人私聊」會意外變成「他到哪個伺服器都能用」）。
 * 私聊：只看 user。
 *
 * 討論串：白名單只看自己的 id（文件寫明），黑名單連母頻道（parentId）一起看；
 * 否則在被禁的頻道開一個討論串就能繞過黑名單。
 *
 * `deny.self`（本人用 /blacklist 退出）不擋伺服器頻道：他的訊息要當上下文，只是不回、不按 reaction
 * （見 `isSilentMessage`）。私聊沒有上下文可言，仍然全擋。`deny.users` 是管理員封鎖，一律擋。
 */
export function isConversationAllowed(cfg, { guildId, channelId, parentId = null, userId }) {
  const id = String(userId);
  if (cfg.deny.users.includes(id)) return false;
  if (!guildId && cfg.deny.self.includes(id)) return false;

  if (guildId) {
    const guild = String(guildId);
    const channel = String(channelId);
    if (cfg.deny.guilds.includes(guild) || cfg.deny.channels.includes(channel)) return false;
    if (parentId && cfg.deny.channels.includes(String(parentId))) return false;
    if (cfg.allow.guilds.includes(guild) || cfg.allow.channels.includes(channel)) return true;
    const noGuildRules = cfg.allow.guilds.length === 0 && cfg.allow.channels.length === 0;
    return noGuildRules && cfg.allowAllWhenEmpty;
  }

  if (cfg.allow.users.includes(String(userId))) return true;
  return cfg.allow.users.length === 0 && cfg.allowAllWhenEmpty;
}

/**
 * 一輪結束時要不要替會話執行 /compact。DSH 自己的自動壓縮已在 preset 關掉，這是唯一一層。
 * 壓縮慢失敗後可能有退避期（retryAt，只在失敗拖了 30 秒以上時由 autoCompactRetryAfterFailure
 * 設定）：退避期內不自動重試，免得每輪都卡住頻道等逾時；快速失敗不退避，下一個 turn/end
 * 就再試。到期後照常。手動 /compact 不走這裡，不受退避影響。
 */
export function shouldAutoCompact({ tokens, threshold, retryAt, now = Date.now() }) {
  if (Number.isFinite(retryAt) && now < retryAt) return false;
  return threshold > 0 && Number.isFinite(tokens) && tokens > threshold;
}

export const AUTO_COMPACT_RETRY_MS = 10 * 60 * 1000;
export const AUTO_COMPACT_SLOW_FAIL_MS = 30_000;

/**
 * 自動壓縮失敗要不要退避。快速失敗多半是會話還在忙（排隊工作沒跑完），下一個 turn/end
 * 再試就能成，退避只會白等；慢失敗是壓縮真的卡很久才失敗，每輪重試都會把頻道閘門卡在
 * 逾時上，所以退避 10 分鐘。這跟 b2a887a 移除的舊冷卻無關：舊冷卻刻意不套用在失敗上，
 * 這裡只在拖很久才失敗時退避。
 */
export function autoCompactRetryAfterFailure({ startedAt, now = Date.now() }) {
  return now - startedAt >= AUTO_COMPACT_SLOW_FAIL_MS ? now + AUTO_COMPACT_RETRY_MS : null;
}

const SLASH_COMMAND_RE = /^\/([a-z][a-z0-9_-]*)(?=$|[\t\n\r ])/iu;

/**
 * 橋接能直接執行的 DSH 指令。其他指令（`/plan`、`/goal`、`/permission`、`/export`…）
 * 會改到 UI 才看得到的狀態或需要下載控制項，一律只提示回 Web GUI。
 */
const BRIDGE_SLASH_COMMANDS = new Set(['compact']);

/**
 * `/compact`、`／Compact` → `{ name: 'compact', line: '/compact' }`。
 * 全形斜線與大小寫先正規化；不是 DSH 指令語法就回 null。
 */
export function parseSlashCommand(text) {
  const line = String(text ?? '').normalize('NFKC');
  const match = SLASH_COMMAND_RE.exec(line);
  if (!match) return null;
  const name = match[1].toLowerCase();
  return { name, line: `/${name}${line.slice(match[0].length)}` };
}

/**
 * `/` 開頭訊息在進批次前的去向：
 * - `ignore`：沒叫 bot，直接丟掉，不回、不送模型；只有管理員打的 `executable` 指令例外。
 * - `deny`：有叫 bot 但不是管理員。
 * - `handle`：交給 handleSlashText。
 * - `chat`：不是 `/` 開頭，照一般聊天。
 * `executable` 是呼叫端判斷的「橋接能直接執行」（目前只有 `/compact`），
 * 讓沒 @bot 的 `/compact` 也有效，但 `/s`、`/home/...` 這種閒聊不會被公開回覆。
 */
export function slashInputAction({ text, direct, isOwner, executable = false }) {
  if (!String(text ?? '').normalize('NFKC').startsWith('/')) return 'chat';
  if (!direct) return executable && isOwner ? 'handle' : 'ignore';
  return isOwner ? 'handle' : 'deny';
}

/**
 * `/` 開頭訊息的處理順序：確認會話 → 只放行橋接支援的指令 → 執行。
 * 回傳的每一種 kind 都不該再送進模型；呼叫端只負責把結果翻成給人看的字。
 * `executeCommand` 回 undefined 代表 DSH 沒有註冊這個指令。
 */
export async function runSlashCommand({ text, sessionId, executeCommand }) {
  const parsed = parseSlashCommand(text);
  if (!parsed) return { kind: 'invalid' };
  if (!sessionId) return { kind: 'no-session', name: parsed.name };
  if (!BRIDGE_SLASH_COMMANDS.has(parsed.name)) return { kind: 'ui-only', name: parsed.name };
  const value = await executeCommand(sessionId, parsed.line);
  if (value === undefined) return { kind: 'unknown', name: parsed.name };
  return { kind: 'executed', name: parsed.name, outcome: value?.result ?? null };
}

const ADMINISTRATOR = 1n << 3n;

/**
 * `/reset`、`/reload-system-prompt` 誰能用：bot 擁有者，或那個伺服器裡有 Administrator 權限的人。
 * 只有 ManageGuild（管理伺服器）不算；這兩個指令會清掉整個會話，權限要跟其他管理指令一致。
 * 私聊沒有伺服器權限可看，只給擁有者。
 */
export function canResetConversation({ isOwner, guildId, permissions }) {
  if (isOwner) return true;
  return Boolean(guildId) && Boolean(permissions?.has?.(ADMINISTRATOR));
}

/**
 * 掛起的提問與審批誰能回答。
 * 提問只認「這一輪叫 bot 的人」：問題是問他們的，其他人（包括管理員）不能代答。
 * 審批是管理權限，只認 `ownerIds`。其他人的訊息照常進一般對話，不會被吃掉。
 */
export function canAnswerPending({ kind, isOwner, userId, askedUserIds = [] } = {}) {
  if (kind === 'approval') return isOwner === true;
  return askedUserIds.includes(String(userId ?? ''));
}

/** 這一輪的觸發者 → 可回答提問的 userId 清單（字串、去空、去重）。 */
export function questionAudience(users = []) {
  return [...new Set((users ?? []).map((user) => String(user?.userId ?? '')).filter(Boolean))];
}

/** 每日摘要要不要跳過這個人：管理員封鎖（deny.users）或本人用 /blacklist 退出（deny.self）。 */
export function isDeniedUser(cfg, userId) {
  const id = String(userId ?? '');
  return cfg.deny.users.includes(id) || cfg.deny.self.includes(id);
}

/**
 * 這則是不是「本人退出，而且不是在叫 bot」：只當頻道背景，模型不回、不按 reaction。
 * 私聊不算（`deny.self` 在私聊直接全擋）。
 */
export function isSilentMessage(cfg, message, botUserId) {
  const id = String(message?.author?.id ?? '');
  if (!message?.guildId || !cfg.deny.self.includes(id)) return false;
  // discord.js 的 Message 給 Map + repliedUser；搜尋 API 的原始訊息只有 mention 陣列，認不出回覆對象。
  const mentions = message.mentions;
  const mentionedUserIds = Array.isArray(mentions)
    ? mentions.map((user) => user?.id)
    : [...(mentions?.users?.keys() ?? [])];
  return !shouldHandleGuildMessage({
    mentionedUserIds,
    repliedUserId: Array.isArray(mentions)
      ? message?.referenced_message?.author?.id ?? null
      : mentions?.repliedUser?.id ?? null,
  }, botUserId, true);
}

/**
 * 模型能不能讀這一則訊息。`deny.users`（管理員封鎖）一律不行；
 * `deny.self` 只有 @bot／回覆 bot 的那一則可以，因為那一則本來就照正常流程處理。
 * 模型自己的不理名單（`isIgnored`）比照 `deny.users`，沒有例外。私聊沒有 self 的例外。
 */
export function canReadMessage(cfg, message, botUserId, isIgnored = () => false) {
  const id = String(message?.author?.id ?? '');
  if (isIgnored(id)) return false;
  if (cfg.deny.users.includes(id)) return false;
  if (!cfg.deny.self.includes(id)) return true;
  if (!message?.guildId) return false;
  return !isSilentMessage(cfg, message, botUserId);
}

/**
 * `view_message` 的 message 參數：#編號（同一個頻道看過的）優先，查不到才當訊息 ID。
 * 編號是 6 個字母數字，訊息 ID 是 17~20 位數字，不會撞。
 */
export function viewMessageTarget(value, lookupRef) {
  const given = String(value ?? '').trim();
  const id = given.replace(/^#/, '');
  return lookupRef(given) ?? (/^\d{17,20}$/.test(id) ? id : null);
}

/** `view_message` 的 channel 參數：空字串 = 目前頻道；`<#id>` 與純 id 都收，其他回 null。 */
export function viewChannelId(value) {
  const given = String(value ?? '').trim();
  if (!given) return '';
  const id = given.replace(/^<#(\d+)>$/, '$1');
  return /^\d{17,20}$/.test(id) ? id : null;
}

// 控制台貼的訊息連結：抓 guild／channel／message 三段。只要完整網址，不吃裸 id。
export function parseMessageLink(value) {
  const match = /^(?:https?:\/\/)?(?:www\.)?(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/channels\/(\d{5,25})\/(\d{5,25})\/(\d{5,25})\/?$/.exec(String(value ?? '').trim());
  return match ? { guildId: match[1], channelId: match[2], messageId: match[3] } : null;
}

/** `/blacklist`：把一個人加入或移出 deny.self（自己退出的名單），其他欄位原樣保留。 */
export function withSelfMutedUser(deny, userId, muted) {
  const id = String(userId);
  const others = deny.self.filter((user) => user !== id);
  return { ...deny, self: muted ? [...others, id] : others };
}

const PROGRESS_DETAIL_MAX = 80;
const PROGRESS_LINES_MAX = 6;
// 發訊息、貼圖、reaction、投票、修改、收回本身就看得到，不用再列進度。
const PROGRESS_SILENT = new Set([
  'mcp__discord__send_message', 'mcp__discord__send_image', 'mcp__discord__send_voice', 'mcp__discord__send_voice_file', 'mcp__discord__send_sticker', 'mcp__discord__add_reaction',
  'mcp__discord__remove_reaction', 'mcp__discord__set_quiet', 'mcp__discord__set_custom_status', 'mcp__discord__ignore_user', 'mcp__discord__schedule_followup',
  'mcp__discord__create_poll', 'mcp__discord__edit_message', 'mcp__discord__delete_message',
  // 給開發者的意見不該在頻道留下任何痕跡。
  'mcp__discord__submit_feedback', 'mcp__discord__list_feedback', 'mcp__discord__edit_feedback',
  'mcp__slang__lookup_slang', 'mcp__slang__record_slang', 'mcp__slang__record_channel_tag',
]);
const PROGRESS_LABELS = {
  'mcp__web-search-safe__web_search': ['🔍 搜尋', (args) => args.query],
  'mcp__web-search-safe__web_fetch': ['🌐 讀取網頁', (args) => { try { return new URL(args.url).host; } catch { return ''; } }],
  'mcp__discord__send_prts_artwork': ['🖼️ 送立繪', (args) => args.artwork_id],
  'mcp__discord__get_prts_artwork': ['🖼️ 看立繪', (args) => args.artwork_id],
  'mcp__discord__read_history': ['📜 翻聊天紀錄'],
  'mcp__discord__search_history': ['🔎 搜尋聊天紀錄', (args) => args.query],
  'mcp__discord__recall_history': ['🔎 用意思找舊訊息', (args) => args.query],
  'mcp__discord__view_message': ['🔎 看一則訊息'],
  'mcp__discord__user_info': ['👤 查看群友資料'],
  'mcp__discord__server_info': ['🏠 查看伺服器資訊'],
  'mcp__discord__conversation_stats': ['📊 查對話次數'],
  'mcp__discord__search_emojis': ['😀 找表情'],
  'mcp__discord__search_stickers': ['🖼️ 找貼圖'],
  'mcp__discord__search_gifs': ['🎞️ 找 GIF', (args) => args.query],
  'mcp__discord__remember_user': ['📝 記下群友的事'],
  'mcp__discord__forget_user_fact': ['🗑️ 刪掉一條記憶'],
  'mcp__discord__note_event': ['📝 記下頻道事件'],
  'mcp__discord__search_notes': ['📝 查頻道筆記', (args) => args.query],
  'mcp__discord__forget_note': ['🗑️ 刪頻道筆記'],
  'mcp__discord__propose_knowledge': ['📝 收下知識（等管理員確認）'],
  'mcp__discord__save_meme': ['🖼️ 存梗圖', (args) => args.name],
  'mcp__discord__search_memes': ['🖼️ 找梗圖', (args) => args.query],
  'mcp__discord__forget_meme': ['🗑️ 刪梗圖', (args) => args.name],
  'mcp__discord__run_script': ['🧮 跑程式', (args) => (args.language === 'node' ? 'Node' : 'Python')],
  'mcp__trade__list_symbols': ['📋 查可交易商品', (args) => args.query],
  'mcp__trade__get_quote': ['📈 查股價', (args) => args.query],
  'mcp__trade__place_order': ['📝 模擬下單', (args) => `${args.side === 'sell' ? '賣' : '買'} ${args.symbol} ${args.quantity} 股`],
  'mcp__trade__cancel_order': ['🚫 取消模擬訂單'],
  'mcp__trade__get_order': ['🧾 查模擬訂單'],
  'mcp__trade__get_portfolio': ['💼 查模擬持股'],
  'mcp__trade__get_leaderboard': ['🏆 查模擬排行'],
  'mcp__trade__get_bot_portfolio': ['🤖 查 Bot 持股'],
  'mcp__trade__bot_place_order': ['🤖 模擬下單'],
  // 生圖要一兩分鐘，進度至少讓頻道知道在畫，不是卡住。
  'generate_image': ['🎨 畫圖'],
  'mcp__discord__cancel_image': ['🛑 取消生圖'],
  'mcp__discord__job_status': ['📋 查背景工作'],
};

/** 一次工具呼叫在 Discord 進度訊息裡的那一行；不用列的回 null。args 是 DSH 事件裡的 JSON 字串。 */
export function describeToolCall(name, args) {
  if (PROGRESS_SILENT.has(name)) return null;
  const known = PROGRESS_LABELS[name];
  if (!known) return `🔧 使用工具：${String(name).split('__').at(-1)}`;
  const [label, pick] = known;
  let detail = '';
  try {
    detail = String(pick?.(JSON.parse(args)) ?? '');
  } catch { /* 參數壞掉就只顯示動作 */ }
  detail = detail.replace(/[\s`]+/g, ' ').trim();
  if (detail.length > PROGRESS_DETAIL_MAX) detail = `${detail.slice(0, PROGRESS_DETAIL_MAX)}…`;
  return detail ? `${label}：${detail}` : label;
}

/** 進度訊息內容：Discord 的 `-#` 小字，只留最後幾步。 */
export function formatProgress(lines) {
  return lines.slice(-PROGRESS_LINES_MAX).map((line) => `-# ${line}`).join('\n');
}

const SEARCH_TERMS_MAX = 8;

/** search_history 的搜尋詞：全形轉半形、轉小寫，用空白分開。 */
export function searchTerms(query) {
  return String(query ?? '').normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean).slice(0, SEARCH_TERMS_MAX);
}

/** 每個詞都出現才算符合；沒有詞不算（只用 from 找人時另外判斷）。 */
export function matchesTerms(text, terms) {
  if (!terms.length) return false;
  const haystack = String(text ?? '').normalize('NFKC').toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

/** DSH 壓縮上下文期間貼在頻道的提示：壓縮要十幾秒，只有「正在輸入」看不出在做什麼。 */
export const COMPACT_NOTICE = '-# 🍚 吃太多白飯，正在減肥，稍等一下…';

/**
 * 頻道訊息是否在叫 bot。
 *
 * 判斷依據只有兩個，都來自 Discord 的結構化欄位：@ 到 bot，或回覆的對象是 bot。
 * 不去猜「這句話像不像在問我」——那會讓 bot 在別人的對話裡亂接話。
 */
export function shouldHandleGuildMessage({ mentionedUserIds, repliedUserId }, botUserId, requireMention) {
  if (!requireMention) return true;
  const bot = String(botUserId);
  if ((mentionedUserIds ?? []).map(String).includes(bot)) return true;
  return repliedUserId !== null && repliedUserId !== undefined && String(repliedUserId) === bot;
}

/**
 * 去掉訊息裡的 @bot，避免把 mention 原文送進模型。
 * replacement 換掉 @bot 的位置；給模型看的內文傳 '@你'，刪光的話模型只看到 ★、
 * 找不到自己被 @ 在哪，會把 ★ 當成橋接標錯人（2026-11-19 實際遇過）。
 */
export function stripBotMention(content, botUserId, replacement = ' ') {
  if (!/^\d+$/.test(String(botUserId))) throw new TypeError('botUserId 必須是數字字串');
  return String(content ?? '').replace(new RegExp(`<@!?${botUserId}>`, 'g'), replacement).trim();
}

/**
 * 這則訊息要不要整則跳過？開頭打 `\//` 就是「只給人看」。
 * Discord 客戶端會攔截 `/` 開頭、跳出指令選單，所以實際要打 `\//`；
 * 畫面會吃掉反斜線，其他人看到的是 `//`。`\o/` 這類顏文字不會中。
 */
export function isSkippedMessage(content, botUserId) {
  return /^\\?\/\//.test(stripBotMention(content, botUserId).normalize('NFKC'));
}

/** 審批回答 → DSH 的 outcome；看不懂就回 null（呼叫端會再問一次）。 */
export function parseApprovalAnswer(text) {
  const t = String(text ?? '').trim().toLowerCase();
  if (APPROVE_WORDS.has(t)) return 'allowed-once';
  if (REJECT_WORDS.has(t)) return 'rejected';
  return null;
}

/**
 * 把一則回覆配到 agent 的提問上。
 * 命中選項文字 → `selected`；否則整段當自訂答案（`custom`）。
 */
export function questionAnswersFor(questions, text) {
  const answer = String(text ?? '').trim();
  const key = answer.toLowerCase();
  return (questions ?? []).map((q) => {
    const hit = (q.options ?? []).find((o) => String(o.label ?? '').trim().toLowerCase() === key);
    if (hit) return { id: q.id, selected: [hit.label] };
    return { id: q.id, selected: [], custom: answer };
  });
}

/**
 * 依 Discord 上限切段。內容原樣保留（Discord 吃 Markdown），只處理長度與代理對。
 * 重用共用切法：它在換行邊界切、不切開 emoji。
 */
export function splitDiscordMessage(text, max = DISCORD_MAX_CHARS) {
  return splitForCharLimit(String(text ?? ''), max);
}

/**
 * 讀會話映射。
 *
 * 檔案壞掉就拋：靜默重建成空映射會讓每個頻道都開新會話（上下文全失），
 * 而緊接著的存檔會把那份空映射寫回磁碟，變成永久遺失。
 */
export function loadSessions(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return { sessions: {} };
    throw error;
  }
  if (!raw.trim()) return { sessions: {} };
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  const doc = JSON.parse(text);
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error(`${file} 格式錯誤`);
  const sessions = {};
  for (const [key, sessionId] of Object.entries(doc.sessions ?? {})) {
    if (typeof sessionId !== 'string' || !sessionId) {
      throw new Error(`${file} 的 ${key} 不是有效的 session id`);
    }
    sessions[key] = sessionId;
  }
  return { sessions };
}

/** 原子寫：先寫 .tmp 再 rename，避免半截檔案。 */
export function saveSessions(file, sessions) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, sessions }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

/**
 * 讀「sessionId → 建立時用的 preset」映射。
 *
 * 這份只用來顯示（`/status`、控制台會話表），壞檔不該拖垮橋接：回空映射加警告，
 * 讓 `/status` 退回「未知（舊會話）」。
 * @returns {{presets: Record<string,string>, warning: string|null}}
 */
export function loadSessionPresets(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return { presets: {}, warning: null };
    return { presets: {}, warning: `會話 preset 檔讀取失敗（${error?.message ?? error}），已忽略` };
  }
  let doc;
  try {
    doc = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
  } catch (error) {
    return { presets: {}, warning: `會話 preset 檔不是合法 JSON（${error?.message ?? error}），已忽略` };
  }
  if (doc?.version !== 1 || !doc.presets || typeof doc.presets !== 'object' || Array.isArray(doc.presets)) {
    return { presets: {}, warning: '會話 preset 檔格式錯誤，已忽略' };
  }
  const presets = {};
  for (const [sessionId, preset] of Object.entries(doc.presets)) {
    if (typeof sessionId !== 'string' || !sessionId || typeof preset !== 'string' || !preset.trim()) continue;
    presets[sessionId] = preset.trim();
  }
  return { presets, warning: null };
}

/** 原子寫「sessionId → preset」映射。 */
export function saveSessionPresets(file, presets) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify({ version: 1, presets }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

/**
 * 這個 DSH 錯誤是「現在連不上，等一下再試」還是「再試也沒用」。
 *
 * 只有前者會進斷線佇列；session/not-found、model-unavailable、preset 缺失之類的
 * 重試只會無限循環，必須直接回報給使用者。
 */
export function isTransientDshError(error) {
  const message = String(error?.message ?? error ?? '');
  if (!message) return false;
  if (/session\/|model-unavailable|preset |not-found|invalid request/i.test(message)) return false;
  return /fetch failed|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket|network|timeout|逾時|invalid server-response|DSH 鉴权|401|502|503|504/i.test(message);
}
