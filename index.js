const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const dotenv = require('dotenv');

const ENV_PATH = path.join(__dirname, '.env');
if (fs.existsSync(ENV_PATH)) {
    const envBuf = fs.readFileSync(ENV_PATH);
    let rawEnv = envBuf.toString('utf8');
    // Se tiver muitos NULs, provavelmente esta em UTF-16LE.
    if (rawEnv.includes('\u0000')) {
        rawEnv = envBuf.toString('utf16le');
    }
    rawEnv = rawEnv.replace(/^\uFEFF/, '');
    const parsed = dotenv.parse(rawEnv);
    // Preenche process.env sem sobrescrever valores ja definidos.
    for (const [key, value] of Object.entries(parsed)) {
        if (process.env[key] === undefined) process.env[key] = value;
    }
} else {
    console.error('[ERRO] Arquivo .env nao encontrado em:', ENV_PATH);
}
const express = require('express');
const axios = require('axios');
const multer = require('multer');

// ...existing code...

const cors = require('cors');

const app = express();
// Necessário quando está atrás de proxy/túnel (ex: ngrok) para `req.protocol` refletir `x-forwarded-proto`
app.set('trust proxy', true);
app.use(cors());
// Limite maior: o resultado da Metrics API (callback da Infobip) pode ter muitas linhas.
app.use(express.json({ limit: '10mb' }));

app.use(express.static(path.join(__dirname, 'public'))); // Serve a interface estática
app.use('/assets', express.static(path.join(__dirname, 'assets')));
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

const UPLOADS_DIR = path.join(__dirname, 'uploads');
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });

const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOADS_DIR),
    filename: (req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase();
        const base = path.basename(file.originalname, ext).replace(/[^a-z0-9_-]/gi, '_');
        cb(null, `${Date.now()}_${base}${ext}`);
    }
});

const upload = multer({
    storage,
    limits: { fileSize: 5 * 1024 * 1024 },
    fileFilter: (req, file, cb) => {
        const ok = ['image/jpeg', 'image/jpg'].includes(file.mimetype);
        if (!ok) return cb(new Error('Apenas imagens JPG s??o permitidas'));
        cb(null, true);
    }
});

function cloneTemplate(template) {
    return JSON.parse(JSON.stringify(template));
}

async function processWithConcurrency(items, limit, handler) {
    const results = new Array(items.length);
    let cursor = 0;

    async function worker() {
        while (cursor < items.length) {
            const currentIndex = cursor++;
            results[currentIndex] = await handler(items[currentIndex], currentIndex);
        }
    }

    const workerCount = Math.min(Math.max(limit, 1), items.length || 1);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    return results;
}

// --- Log em tempo real (SSE) ---
const logClients = new Set();

function broadcastLog(payload) {
    const data = `data: ${JSON.stringify(payload)}\n\n`;
    for (const client of logClients) {
        client.write(data);
    }
}



// Configurações das APIs
// Garante que a chave não tenha 'App ' duplicado se o usuário colocou no .env
function normalizeApiKey(raw) {
    const key = String(raw || '').trim();
    return /^App\s+/i.test(key) ? key.replace(/^App\s+/i, '') : key;
}
// Garante que a URL base tenha https:// e nao tenha barra final
function normalizeBaseUrl(raw) {
    let url = String(raw || '').trim();
    if (!url) return '';
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
    return url.replace(/\/+$/, '');
}

const INFOBIP_API_KEY = normalizeApiKey(process.env.INFOBIP_API_KEY);
const INFOBIP_BASE_URL = normalizeBaseUrl(process.env.INFOBIP_BASE_URL);
const SENDER_LOOKUP_TIMEOUT_MS = Math.min(
    Math.max(parseInt(process.env.SENDER_LOOKUP_TIMEOUT_MS || '30000', 10) || 30000, 2000),
    120000
);

function createInfobipClient(baseUrl, apiKey) {
    return axios.create({
        baseURL: baseUrl || undefined,
        timeout: 30000,
        headers: {
            'Authorization': `App ${apiKey}`,
            'Accept': 'application/json'
        }
    });
}

// --- Multi-conta ---
// A tela pode mandar a conta Infobip nos headers x-infobip-base-url / x-infobip-api-key.
// Sem esses headers, vale a conta padrao do .env (comportamento antigo).
// So aceitamos hosts da Infobip (ex: xxxx.api.infobip.com, xxxx.api-us.infobip.com) para o
// servidor nao virar proxy para qualquer endereco (SSRF).
const INFOBIP_HOST_RE = /^[a-z0-9-]+\.api(-[a-z0-9]+)?\.infobip\.com$/i;

class InfobipAccountError extends Error {}

function resolveInfobipAccount(req) {
    const headerBaseUrl = req.get('x-infobip-base-url');
    const headerApiKey = req.get('x-infobip-api-key');

    if (headerBaseUrl || headerApiKey) {
        if (!headerBaseUrl || !headerApiKey) {
            throw new InfobipAccountError('Informe a Base URL e a API Key da conta Infobip.');
        }
        const baseUrl = normalizeBaseUrl(headerBaseUrl);
        let parsed;
        try { parsed = new URL(baseUrl); } catch (e) {
            throw new InfobipAccountError('Base URL da Infobip invalida.');
        }
        if (parsed.protocol !== 'https:' || !INFOBIP_HOST_RE.test(parsed.hostname) || parsed.pathname !== '/') {
            throw new InfobipAccountError('Base URL precisa ser do tipo https://xxxx.api.infobip.com (copie do portal da Infobip).');
        }
        const apiKey = normalizeApiKey(headerApiKey);
        const host = parsed.hostname.toLowerCase();
        return {
            baseUrl: `https://${host}`,
            apiKey,
            host,
            isDefault: false,
            client: createInfobipClient(`https://${host}`, apiKey)
        };
    }

    if (!INFOBIP_API_KEY || !INFOBIP_BASE_URL) {
        throw new InfobipAccountError('Nenhuma conta Infobip informada na tela e o .env nao tem INFOBIP_API_KEY / INFOBIP_BASE_URL.');
    }
    return {
        baseUrl: INFOBIP_BASE_URL,
        apiKey: INFOBIP_API_KEY,
        host: (() => { try { return new URL(INFOBIP_BASE_URL).hostname.toLowerCase(); } catch { return 'default'; } })(),
        isDefault: true,
        client: defaultInfobipClient
    };
}

const defaultInfobipClient = createInfobipClient(INFOBIP_BASE_URL, INFOBIP_API_KEY);

// Middleware: resolve a conta e guarda em req.infobip (400 se a conta informada for invalida)
function withInfobipAccount(req, res, next) {
    try {
        req.infobip = resolveInfobipAccount(req);
        return next();
    } catch (e) {
        if (e instanceof InfobipAccountError) return res.status(400).json({ error: e.message });
        return next(e);
    }
}

const SENDERS_FILE = path.join(__dirname, 'senders.json');

function normalizeSenderNumber(value) {
    const digits = String(value || '').replace(/\D/g, '');
    if (!digits) return '';
    if (digits.startsWith('55')) return digits;
    if (digits.length === 10 || digits.length === 11) return `55${digits}`;
    return digits;
}

function getSenderNumber(senderData) {
    return normalizeSenderNumber(
        senderData?.phoneNumber ||
        senderData?.number ||
        senderData?.numberKey ||
        senderData?.sender ||
        senderData?.address
    );
}

function hasWhatsAppCapability(numberData) {
    const values = [
        numberData?.channel,
        numberData?.channelCode,
        numberData?.resourceType,
        numberData?.type,
        ...(Array.isArray(numberData?.capabilities) ? numberData.capabilities : [numberData?.capabilities])
    ];

    return values
        .filter(Boolean)
        .some(value => String(value).toUpperCase().includes('WHATSAPP'));
}

function upsertSender(senders, senderData) {
    const phoneNumber = getSenderNumber(senderData);
    if (!phoneNumber) return senders;

    const normalizedSender = {
        ...senderData,
        phoneNumber,
        displayName: senderData.displayName || senderData.name || senderData.number || phoneNumber
    };

    const index = senders.findIndex(s => normalizeSenderNumber(s.phoneNumber) === phoneNumber);
    if (index >= 0) {
        senders[index] = { ...senders[index], ...normalizedSender };
    } else {
        senders.push(normalizedSender);
    }

    return senders;
}

// Helper para ler/escrever senders
function getSenders() {
    try {
        if (!fs.existsSync(SENDERS_FILE)) return [];
        return JSON.parse(fs.readFileSync(SENDERS_FILE, 'utf8'));
    } catch (e) { return []; }
}

function saveSender(senderData) {
    const senders = getSenders();
    upsertSender(senders, senderData);
    fs.writeFileSync(SENDERS_FILE, JSON.stringify(senders, null, 2));
}

// --- Cache em disco da lista de senders vinda da Infobip ---
// Como a rede/proxy daqui as vezes derruba a paginacao e a lista volta incompleta,
// guardamos a uniao acumulada. Assim a lista NUNCA regride: cada busca so acrescenta.
// Cada conta Infobip tem o seu cache (senao os senders de contas diferentes se misturam).
// A conta padrao do .env continua no arquivo antigo senders-cache.json.
const SENDERS_CACHE_FILE = path.join(__dirname, 'senders-cache.json');
const SENDERS_CACHE_DIR = path.join(__dirname, 'senders-cache');

function senderCacheFileFor(account) {
    if (!account || account.isDefault) return SENDERS_CACHE_FILE;
    const safeHost = String(account.host || 'conta').replace(/[^a-z0-9.-]/gi, '_');
    return path.join(SENDERS_CACHE_DIR, `${safeHost}.json`);
}

function readSenderCache(account) {
    try {
        const file = senderCacheFileFor(account);
        if (!fs.existsSync(file)) return [];
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        return Array.isArray(data) ? data : [];
    } catch (e) { return []; }
}

function mergeAndPersistSenders(account, freshList) {
    const byPhone = new Map();
    const keyOf = v => String(v || '').replace(/\D+/g, '');
    for (const s of readSenderCache(account)) {
        const p = keyOf(s.phoneNumber);
        if (p) byPhone.set(p, s);
    }
    for (const s of (Array.isArray(freshList) ? freshList : [])) {
        const p = keyOf(s.phoneNumber);
        if (!p) continue;
        byPhone.set(p, { ...(byPhone.get(p) || {}), ...s }); // dado fresco sobrescreve
    }
    const merged = Array.from(byPhone.values());
    try {
        const file = senderCacheFileFor(account);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(merged, null, 2));
    } catch (e) {}
    return merged;
}

// Rota de teste
app.get('/health', (req, res) => {
  res.json({ status: 'OK', message: 'API está funcionando' });
});

// Qual e a conta padrao do .env (so nome e host; a chave nunca sai do servidor)
app.get('/api/infobip/default-account', (req, res) => {
    const configured = Boolean(INFOBIP_API_KEY && INFOBIP_BASE_URL);
    let host = '';
    try { host = configured ? new URL(INFOBIP_BASE_URL).hostname : ''; } catch (e) {}
    res.json({
        configured,
        name: String(process.env.INFOBIP_ACCOUNT_NAME || '').trim() || null,
        host
    });
});

// Stream de logs (Server-Sent Events)
app.get('/api/logs/stream', (req, res) => {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        if (res.flushHeaders) res.flushHeaders();

        res.write(`data: ${JSON.stringify({ type: 'info', message: 'Conectado ao log em tempo real.' })}\n\n`);
        logClients.add(res);

        req.on('close', () => {
                logClients.delete(res);
        });
});

// --- Rotas de Gerenciamento de Senders ---

// Adicionar sender localmente para historico/status; nao alimenta o dropdown dinamico.
app.post('/api/senders/local', (req, res) => {
    try {
        const phoneNumberRaw = req.body?.phoneNumber;
        const displayNameRaw = req.body?.displayName;
        if (!phoneNumberRaw) return res.status(400).json({ error: 'phoneNumber é obrigatório' });

        const phoneNumber = String(phoneNumberRaw).replace(/\D+/g, '');
        if (!phoneNumber) return res.status(400).json({ error: 'phoneNumber inválido' });

        const displayName = displayNameRaw ? String(displayNameRaw) : phoneNumber;

        saveSender({
            phoneNumber,
            displayName,
            status: 'LOCAL',
            source: 'LOCAL'
        });

        res.json({ success: true, sender: { phoneNumber, displayName } });
    } catch (e) {
        res.status(500).json({ error: 'Falha ao salvar sender local' });
    }
});

// Listar Senders dinamicamente pela Infobip/WhatsApp APIs
app.get('/api/senders', async (req, res) => {
    let allSenders = [];

    let account;
    try {
        account = resolveInfobipAccount(req);
    } catch (e) {
        if (!(e instanceof InfobipAccountError)) throw e;
        // Sem conta valida: avisa a tela, mas devolve o cache da conta padrao (comportamento antigo).
        console.error(`[ERRO] ${e.message}`);
        const hasHeaders = req.get('x-infobip-base-url') || req.get('x-infobip-api-key');
        return hasHeaders ? res.status(400).json({ error: e.message }) : res.json(readSenderCache(null));
    }
    const { baseUrl: INFOBIP_BASE_URL, apiKey: INFOBIP_API_KEY, client: infobipClient } = account;

    console.log(`[DEBUG] Tentando buscar senders na API (conta: ${account.host})...`);

    function normalizeMsisdn(value) {
        const digits = String(value || '').replace(/\D+/g, '');
        return digits;
    }

    function isLikelyMsisdn(digits) {
        // E.164 sem +. Evita IDs enormes.
        return /^\d{10,15}$/.test(digits);
    }

    function extractPhoneNumber(item) {
        if (!item) return '';
        const candidates = [];

        // Formatos mais comuns
        if (typeof item.phoneNumber === 'string' || typeof item.phoneNumber === 'number') candidates.push(item.phoneNumber);
        if (typeof item.sender === 'string' || typeof item.sender === 'number') candidates.push(item.sender);
        if (typeof item.number === 'string' || typeof item.number === 'number') candidates.push(item.number);
        if (typeof item.msisdn === 'string' || typeof item.msisdn === 'number') candidates.push(item.msisdn);
        if (typeof item.numberKey === 'string' || typeof item.numberKey === 'number') candidates.push(item.numberKey);

        // Aninhados
        if (item.phoneNumber && typeof item.phoneNumber === 'object') {
            if (item.phoneNumber.phoneNumber) candidates.push(item.phoneNumber.phoneNumber);
            if (item.phoneNumber.msisdn) candidates.push(item.phoneNumber.msisdn);
        }
        if (item.sender && typeof item.sender === 'object') {
            if (item.sender.phoneNumber) candidates.push(item.sender.phoneNumber);
            if (item.sender.msisdn) candidates.push(item.sender.msisdn);
        }
        if (item.numberKey && typeof item.numberKey === 'object') {
            if (item.numberKey.numberKey) candidates.push(item.numberKey.numberKey);
            if (item.numberKey.phoneNumber) candidates.push(item.numberKey.phoneNumber);
            if (item.numberKey.msisdn) candidates.push(item.numberKey.msisdn);
        }
        if (item.number && typeof item.number === 'object') {
            if (item.number.number) candidates.push(item.number.number);
            if (item.number.phoneNumber) candidates.push(item.number.phoneNumber);
            if (item.number.msisdn) candidates.push(item.number.msisdn);
        }

        for (const c of candidates) {
            const digits = normalizeMsisdn(c);
            if (isLikelyMsisdn(digits)) return digits;
        }

        return '';
    }

    function upsertSender(senderObj) {
        const phoneNumber = extractPhoneNumber(senderObj);
        if (!phoneNumber) return;
        const displayName = senderObj.displayName || senderObj.name || phoneNumber;
        const source = senderObj.source || 'API';
        const status = senderObj.status || 'VERIFIED';

        const existingIndex = allSenders.findIndex(s => String(s.phoneNumber).replace(/\D+/g, '') === phoneNumber);
        if (existingIndex === -1) {
            allSenders.push({ phoneNumber, displayName, status, source });
        } else {
            allSenders[existingIndex] = {
                ...allSenders[existingIndex],
                phoneNumber,
                displayName,
                status,
                source
            };
        }
    }

    // 1) Numbers API (nem sempre contem todos os WhatsApp senders)
    try {
        // Tenta buscar da API da Infobip (Números comprados/registrados)
        const response = await infobipClient.get('/numbers/1/numbers', {
            timeout: SENDER_LOOKUP_TIMEOUT_MS
        });

        console.log('[DEBUG] Resposta API Numbers:', response.status);

        if (response.data && response.data.numbers) {
            const apiSenders = response.data.numbers
                .filter(n => hasWhatsAppCapability(n))
                .map(n => ({
                    phoneNumber: getSenderNumber(n),
                    displayName: n.displayName || n.name || n.number || n.numberKey || getSenderNumber(n), 
                    status: 'VERIFIED',
                    source: 'API'
                }))
                .filter(sender => sender.phoneNumber);

            console.log(`[DEBUG] Encontrados ${apiSenders.length} senders de WhatsApp na API.`);

            // Mesclar evitando duplicatas (Prioriza o API se existir)
            apiSenders.forEach(apiSender => {
                upsertSender(apiSender);
            });
        }
    } catch (error) {
        console.error('Erro ao buscar numbers da Infobip:', error.response?.status, error.message);
        if (error.response?.status === 401) {
            console.error('[ERRO CRÍTICO] Falha de Autenticação (401). Verifique sua API KEY no .env.');
        }
        if (error.response?.status === 403) {
            console.error('[ERRO] Permissão negada para listar Numbers.');
        }
    }

    // 2) WhatsApp senders API (tenta mais de um endpoint)
    function extractListFromResponseData(data) {
        return Array.isArray(data)
            ? data
            : (Array.isArray(data?.senders) ? data.senders : (Array.isArray(data?.results) ? data.results : []));
    }

    function withHighLimit(urlPath) {
        // Tenta buscar mais itens em uma única chamada quando a API suportar.
        // v1 ignora estes parametros e devolve tudo; v2 usa "size" (ignora "limit") e pagina.
        const params = [];
        if (!/([?&])limit=\d+/i.test(urlPath)) params.push('limit=1000');
        if (!/([?&])size=\d+/i.test(urlPath)) params.push('size=50');
        if (params.length === 0) return urlPath;
        return `${urlPath}${urlPath.includes('?') ? '&' : '?'}${params.join('&')}`;
    }

    function setQueryParam(fullUrl, key, value) {
        const u = new URL(fullUrl);
        u.searchParams.set(key, String(value));
        return u.toString();
    }

    function getNextUrlFromResponse(response, currentFullUrl) {
        const data = response?.data;

        // Padrões de "next" por link
        const nextLink = data?.paging?.next || data?.next || data?.nextPage || data?.links?.next?.href || data?.links?.next;
        if (typeof nextLink === 'string' && nextLink.trim()) {
            const trimmed = nextLink.trim();
            return trimmed.startsWith('http') ? trimmed : `${INFOBIP_BASE_URL}${trimmed}`;
        }

        // Paginação padrão Infobip (v2): { paging: { page, size, totalPages } } -> page/totalPages ficam ANINHADOS
        if (data?.paging && typeof data.paging.page === 'number' && typeof data.paging.totalPages === 'number') {
            const nextPage = data.paging.page + 1;
            if (nextPage < data.paging.totalPages) {
                return setQueryParam(currentFullUrl, 'page', nextPage);
            }
        }

        // Paginação por page/totalPages
        if (typeof data?.page === 'number' && typeof data?.totalPages === 'number') {
            const nextPage = data.page + 1;
            if (nextPage < data.totalPages) {
                return setQueryParam(currentFullUrl, 'page', nextPage);
            }
        }
        if (typeof data?.pageNumber === 'number' && typeof data?.totalPages === 'number') {
            const nextPage = data.pageNumber + 1;
            if (nextPage < data.totalPages) {
                return setQueryParam(currentFullUrl, 'pageNumber', nextPage);
            }
        }

        // Paginação por offset/limit/totalCount
        if (typeof data?.offset === 'number' && typeof data?.limit === 'number' && typeof data?.totalCount === 'number') {
            const nextOffset = data.offset + data.limit;
            if (nextOffset < data.totalCount) {
                return setQueryParam(currentFullUrl, 'offset', nextOffset);
            }
        }

        return null;
    }

    async function fetchAllWhatsAppSenders(urlPath) {
        const results = [];
        const seen = new Set();
        let nextUrl = `${INFOBIP_BASE_URL}${withHighLimit(urlPath)}`;

        for (let i = 0; i < 25; i++) {
            let response;
            let lastErr = null;
            // Retry por pagina: a rede/proxy daqui derruba requisicoes; tenta algumas vezes.
            for (let attempt = 1; attempt <= 3; attempt++) {
                try {
                    response = await axios.get(nextUrl, {
                        timeout: SENDER_LOOKUP_TIMEOUT_MS,
                        headers: {
                            'Authorization': `App ${INFOBIP_API_KEY}`,
                            'Accept': 'application/json'
                        }
                    });
                    lastErr = null;
                    break;
                } catch (err) {
                    lastErr = err;
                    console.error(`[DEBUG] Pagina ${i} tentativa ${attempt}/3 falhou: ${err.message}`);
                }
            }
            if (lastErr) {
                // Se ja coletamos algo, devolve o parcial em vez de perder tudo.
                if (results.length > 0) {
                    console.error(`[DEBUG] Desistindo da pagina ${i}; retornando ${results.length} coletados ate aqui.`);
                    break;
                }
                throw lastErr; // primeira pagina falhou: deixa o chamador tentar o proximo endpoint
            }

            const list = extractListFromResponseData(response.data);
            for (const item of list) {
                const phone = extractPhoneNumber(item);
                if (!phone) continue;
                if (seen.has(phone)) continue;
                seen.add(phone);
                results.push(item);
            }

            const computedNext = getNextUrlFromResponse(response, nextUrl);
            if (!computedNext) break;
            nextUrl = computedNext;
        }

        return { status: 200, list: results };
    }

    const waCandidates = ['/whatsapp/2/senders', '/whatsapp/1/senders'];
    for (const candidate of waCandidates) {
        try {
            const { status, list } = await fetchAllWhatsAppSenders(candidate);
            console.log(`[DEBUG] Resposta API WhatsApp senders (${candidate}):`, status);

            let added = 0;
            for (const s of list) {
                const phone = extractPhoneNumber(s);
                if (!phone) continue;
                const name = s.displayName || s.name || phone;
                const st = s.status || 'VERIFIED';
                upsertSender({ phoneNumber: phone, displayName: name, status: st, source: `WHATSAPP_API:${candidate}` });
                added++;
            }
            console.log(`[DEBUG] WhatsApp senders validos adicionados (${candidate}): ${added}`);

            // Se esse endpoint retornou ao menos um sender valido, para por aqui.
            if (added > 0) break;
        } catch (error) {
            const status = error.response?.status;
            if (status && status !== 404) {
                console.error(`Erro ao buscar WhatsApp senders (${candidate}):`, status, error.message);
            } else {
                console.log(`[DEBUG] WhatsApp senders endpoint ${candidate} indisponivel (ignorado).`);
            }
        }
    }
    
    // Mescla com o cache em disco (uniao acumulada) para nunca regredir em buscas parciais.
    const merged = mergeAndPersistSenders(account, allSenders);
    console.log(`[DEBUG] Senders nesta busca: ${allSenders.length} | total acumulado (cache): ${merged.length}`);
    res.json(merged);
});


// Endpoint para buscar todos os números WhatsApp disponíveis na conta Infobip
app.get('/api/available-senders', withInfobipAccount, async (req, res) => {
    try {
        // Busca todos os números comprados/registrados na conta
        const response = await req.infobip.client.get('/numbers/1/numbers');

        // Filtra para manter apenas os que têm 'WHATSAPP' nas capabilities
        const numbers = response.data.numbers || [];
        const whatsappSenders = numbers
            .filter(n => hasWhatsAppCapability(n))
            .map(n => ({
                number: getSenderNumber(n),
                country: n.country,
                type: n.type
            }))
            .filter(sender => sender.number);

        res.json(whatsappSenders);
    } catch (error) {
        console.error('Erro ao buscar números da Infobip:', error.response?.data || error.message);
        res.status(500).json({ error: 'Erro ao buscar senders da Infobip' });
    }
});

// Passo 1: Registrar Sender (Envia SMS/Voz com PIN)
app.post('/api/senders/register', withInfobipAccount, async (req, res) => {
    try {
        const { wabaId, phoneNumber, displayName, type = 'EXTERNAL_SMS' } = req.body;

        if (!wabaId || !phoneNumber) {
            return res.status(400).json({ error: 'WABA ID e Número são obrigatórios' });
        }

        // Endpoint Infobip: Trigger Registration
        const response = await req.infobip.client.post(
            `/whatsapp/1/embedded-signup/registrations/business-account/${wabaId}/senders`,
            {
                countryCode: phoneNumber.substring(0, 2), // Assume codigo do pais no inicio
                phoneNumber: phoneNumber.substring(2),    // Resto do número
                displayName: displayName,
                type: type,
                locale: 'pt_BR'
            }
        );

        // Salva status pendente localmente
        saveSender({ 
            phoneNumber, 
            wabaId, 
            displayName, 
            status: 'PENDING_VERIFICATION' 
        });

        res.json({ success: true, message: 'Código de verificação enviado', data: response.data });

    } catch (error) {
        console.error('Erro ao registrar sender:', error.response?.data || error.message);
        res.status(500).json({ error: error.response?.data || error.message });
    }
});

// Passo 2: Validar o Sender com o PIN
app.post('/api/senders/verify', withInfobipAccount, async (req, res) => {
    try {
        const { phoneNumber, code } = req.body;

        if (!code || !phoneNumber) {
            return res.status(400).json({ error: 'Código e Número são obrigatórios' });
        }

        // Endpoint Infobip: Verify Code
        const response = await req.infobip.client.post(
            `/whatsapp/1/embedded-signup/registrations/senders/${phoneNumber}/verification`,
            { code: code }
        );

        // Atualiza status local
        saveSender({ 
            phoneNumber, 
            status: 'VERIFIED' 
        });

        res.json({ success: true, message: 'Sender verificado com sucesso!', data: response.data });

    } catch (error) {
        console.error('Erro ao verificar sender:', error.response?.data || error.message);
        res.status(500).json({ error: error.response?.data || error.message });
    }
});


// Middleware de Autenticação Interna
const internalAuth = (req, res, next) => {
    const apiKey = process.env.INTERNAL_API_KEY;
    if (!apiKey) return next();
    if (req.headers['x-api-key'] === apiKey) return next();
    return res.status(401).json({ error: 'Não autorizado. x-api-key inválido ou ausente.' });
};

app.use('/api/templates', internalAuth);

// URL publica deste servidor (para a Infobip/Meta conseguirem acessar: imagens e callbacks).
// Atras de um host publico (ngrok, Proxmox) usa o host da requisicao; em localhost usa PUBLIC_BASE_URL.
function getPublicBaseUrl(req) {
    const inferredBaseUrl = `${req.protocol}://${req.get('host')}`;
    const configuredBaseUrl = String(process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
    const isLocalHost = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(req.get('host') || '');
    return (!configuredBaseUrl || !isLocalHost) ? inferredBaseUrl : configuredBaseUrl;
}

function isPrivateHostname(hostname) {
    return /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$)/i.test(hostname || '');
}

// --- Relatorios de disparos (Metrics API da Infobip) ---
// A Metrics API e assincrona: fazemos o pedido (POST), a Infobip processa e entrega o
// resultado no callbackUrl. A tela consulta /api/reports/jobs/:id ate o resultado chegar.
const REPORT_JOB_TTL_MS = 60 * 60 * 1000;
const REPORT_MAX_DAYS = 93;      // limite da Infobip para agregacao por dia
const REPORT_MAX_HOUR_DAYS = 14; // limite da Infobip para agregacao por hora
const REPORT_TZ_OFFSET = '-03:00'; // datas/horas da tela sao no horario de Brasilia
// Ate 14 dias pedimos por HORA (a tela mostra por hora ou por dia no horario de Brasilia);
// acima disso a Infobip so aceita por DIA (dias em UTC).
function buildReportQueries(granularity) {
    return {
        summary: {
            metrics: [
                'TOTAL_SENT_TRAFFIC_COUNT',
                'DELIVERED_TRAFFIC_COUNT',
                'SEEN_OPENED_TRAFFIC_COUNT',
                'FAILED_TRAFFIC_COUNT',
                'UNIQUE_CLICKS_COUNT',
                'TOTAL_CLICKS_COUNT'
            ],
            aggregateBy: [granularity, 'SENDER', 'DIRECTION']
        },
        errors: {
            metrics: ['FAILED_TRAFFIC_COUNT'],
            aggregateBy: ['SENDER', 'DIRECTION', 'ERROR_GROUP', 'ERROR_CODE']
        }
    };
}
const REPORT_PART_NAMES = Object.keys(buildReportQueries('DAY'));
const reportJobs = new Map();
const reportRequestIndex = new Map(); // requestId da Infobip -> { jobId, part }

setInterval(() => {
    const now = Date.now();
    for (const [jobId, job] of reportJobs) {
        if (now - job.createdAt > REPORT_JOB_TTL_MS) {
            for (const part of Object.values(job.parts)) reportRequestIndex.delete(part.requestId);
            reportJobs.delete(jobId);
        }
    }
}, 5 * 60 * 1000).unref();

// Aceita "AAAA-MM-DD" ou "AAAA-MM-DDTHH:mm" (horario de Brasilia).
// "De" sem hora = 00:00; "Ate" sem hora = fim do dia; "Ate" com hora inclui aquele minuto inteiro.
function parseReportBoundary(value, isEnd) {
    const m = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}))?$/.exec(String(value || ''));
    if (!m) return null;
    const base = new Date(`${m[1]}T${m[2] || '00:00'}:00${REPORT_TZ_OFFSET}`);
    if (Number.isNaN(base.getTime())) return null;
    if (!isEnd) return base;
    return new Date(base.getTime() + (m[2] ? 60 * 1000 : 24 * 60 * 60 * 1000));
}

function toInfobipIso(date) {
    return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function applyReportResult(job, partName, payload) {
    const part = job.parts[partName];
    if (!part) return;
    const status = String(payload?.status || '').toUpperCase();
    if (status && status !== 'SUCCESS') {
        part.status = 'FAILED';
        part.failureMessage = payload?.failureMessage || `Infobip retornou status ${status}`;
        return;
    }
    part.status = 'DONE';
    part.columns = Array.isArray(payload?.response?.columns) ? payload.response.columns : [];
    part.rows = Array.isArray(payload?.response?.rows) ? payload.response.rows : [];
    part.totalRows = payload?.response?.totalRows ?? part.rows.length;
}

function reportJobView(job) {
    const parts = Object.values(job.parts);
    const expected = REPORT_PART_NAMES.length;
    const status = parts.some(p => p.status === 'FAILED') ? 'FAILED'
        : (parts.length === expected && parts.every(p => p.status === 'DONE')) ? 'DONE' : 'PENDING';
    return {
        jobId: job.id,
        status,
        account: job.host,
        granularity: job.granularity,
        period: { from: job.from, to: job.to, since: job.since, until: job.until },
        parts: Object.fromEntries(Object.entries(job.parts).map(([name, p]) => [name, {
            status: p.status,
            failureMessage: p.failureMessage || null,
            columns: p.columns || null,
            rows: p.rows || null,
            totalRows: p.totalRows ?? null
        }]))
    };
}

app.post('/api/reports/whatsapp', internalAuth, withInfobipAccount, async (req, res) => {
    const from = String(req.body?.from || '');
    const to = String(req.body?.to || '');
    const since = parseReportBoundary(from, false);
    const requestedUntil = parseReportBoundary(to, true);
    if (!since || !requestedUntil) return res.status(400).json({ error: 'Informe o periodo (De / Ate).' });

    const until = new Date(Math.min(requestedUntil.getTime(), Date.now()));
    if (!(since < until)) return res.status(400).json({ error: 'O inicio precisa ser anterior ao fim (e nao pode ser no futuro).' });
    const days = (until - since) / 86400000;
    if (days > REPORT_MAX_DAYS) {
        return res.status(400).json({ error: `Periodo maximo de ${REPORT_MAX_DAYS} dias.` });
    }
    const granularity = days <= REPORT_MAX_HOUR_DAYS ? 'HOUR' : 'DAY';

    // O callback precisa de um endereco publico https. Se a tela foi aberta por um endereco
    // interno (localhost, IP da rede), cai para o PUBLIC_BASE_URL do .env.
    const isPublicHttps = (base) => {
        try {
            const u = new URL(base);
            return u.protocol === 'https:' && !isPrivateHostname(u.hostname);
        } catch (e) { return false; }
    };
    const configuredPublicBase = String(process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
    const inferredBase = getPublicBaseUrl(req);
    const publicBase = isPublicHttps(inferredBase) ? inferredBase : configuredPublicBase;
    if (!isPublicHttps(publicBase)) {
        return res.status(400).json({
            error: 'A Infobip entrega o relatorio num endereco publico deste servidor, e o endereco atual nao e publico. ' +
                'Acesse pelo endereco de producao/ngrok (https) ou defina PUBLIC_BASE_URL no .env.'
        });
    }

    const job = {
        id: crypto.randomUUID(),
        token: crypto.randomBytes(24).toString('hex'),
        createdAt: Date.now(),
        host: req.infobip.host,
        client: req.infobip.client,
        from, to,
        since: toInfobipIso(since),
        until: toInfobipIso(until),
        granularity,
        parts: {},
        orphans: new Map()
    };
    const callbackUrl = `${publicBase}/api/reports/callback/${job.id}/${job.token}`;
    const filterBy = { channelCodes: ['WHATSAPP'], sentSince: toInfobipIso(since), sentUntil: toInfobipIso(until) };

    reportJobs.set(job.id, job); // registra antes: o callback pode chegar muito rapido
    try {
        for (const [partName, query] of Object.entries(buildReportQueries(granularity))) {
            const response = await req.infobip.client.post('/metrics/1/query-aggregate-data', {
                callbackUrl,
                request: { metrics: query.metrics, aggregateBy: query.aggregateBy, filterBy }
            }, { headers: { 'Content-Type': 'application/json' } });

            const requestId = response.data?.requestId || response.data?.id;
            if (!requestId) throw new Error(`Resposta inesperada da Metrics API: ${JSON.stringify(response.data)}`);
            job.parts[partName] = { requestId, status: 'PENDING', lastStatusCheck: 0 };
            reportRequestIndex.set(requestId, { jobId: job.id, part: partName });
            // Callback chegou antes de guardarmos o requestId? Aplica agora.
            if (job.orphans.has(requestId)) applyReportResult(job, partName, job.orphans.get(requestId));
        }
    } catch (error) {
        const status = error.response?.status;
        const detail = error.response?.data ? JSON.stringify(error.response.data) : error.message;
        console.error('[RELATORIO] Falha ao pedir metricas:', status, detail);
        reportJobs.delete(job.id);
        for (const part of Object.values(job.parts)) reportRequestIndex.delete(part.requestId);
        const msg = status === 401 || status === 403
            ? 'A API Key desta conta nao tem permissao para relatorios. Crie uma chave com o escopo "metrics:manage" no portal da Infobip.'
            : `Erro ao pedir o relatorio para a Infobip: ${detail}`;
        return res.status(status && status < 500 ? 400 : 502).json({ error: msg });
    }

    broadcastLog({ type: 'info', message: `Relatorio solicitado a Infobip (conta: ${job.host}, ${from} a ${to}). Aguardando processamento...` });
    res.status(202).json(reportJobView(job));
});

// Callback da Infobip com o resultado. Sem internalAuth: a protecao e o token secreto do job na URL.
app.post('/api/reports/callback/:jobId/:token', (req, res) => {
    const job = reportJobs.get(req.params.jobId);
    const expected = job ? Buffer.from(job.token) : null;
    const given = Buffer.from(String(req.params.token || ''));
    if (!job || expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) {
        return res.status(404).json({ error: 'Job nao encontrado' });
    }
    const requestId = req.body?.requestId;
    const ref = reportRequestIndex.get(requestId);
    if (ref && ref.jobId === job.id) {
        applyReportResult(job, ref.part, req.body);
    } else if (requestId) {
        job.orphans.set(requestId, req.body);
    }
    console.log(`[RELATORIO] Callback recebido (job ${job.id}, request ${requestId}, status ${req.body?.status}, linhas ${req.body?.response?.rows?.length ?? 0})`);
    const view = reportJobView(job);
    if (view.status === 'DONE') broadcastLog({ type: 'success', message: `Relatorio pronto (conta: ${job.host}).` });
    res.json({ received: true });
});

app.get('/api/reports/jobs/:jobId', internalAuth, async (req, res) => {
    const job = reportJobs.get(req.params.jobId);
    if (!job) return res.status(404).json({ error: 'Relatorio nao encontrado ou expirado. Gere novamente.' });

    // Se demorar, pergunta a Infobip o status (so para detectar falha; os dados chegam pelo callback).
    const now = Date.now();
    for (const part of Object.values(job.parts)) {
        if (part.status !== 'PENDING' || now - job.createdAt < 8000 || now - part.lastStatusCheck < 5000) continue;
        part.lastStatusCheck = now;
        try {
            const { data } = await job.client.get(`/metrics/1/requests/${encodeURIComponent(part.requestId)}`);
            if (String(data?.status || '').toUpperCase() === 'FAILED') {
                part.status = 'FAILED';
                part.failureMessage = data?.failureMessage || 'A Infobip nao conseguiu processar o relatorio.';
            }
        } catch (e) {
            console.error('[RELATORIO] Falha ao consultar status:', e.response?.status, e.message);
        }
    }
    res.json(reportJobView(job));
});

// Rota para criar template em lote (Infobip)
app.post('/api/templates/infobip', withInfobipAccount, upload.single('headerImage'), async (req, res) => {
  try {
    const sender = req.body.sender;
    const copies = req.body.copies;

    // Sender obrigatorio: vem da selecao dinamica feita na tela.
    if (!sender) {
        return res.status(400).json({ error: 'Voce deve selecionar um Sender' });
    }

    let templates = req.body.templates;
    if (typeof templates === 'string') {
        try {
            templates = JSON.parse(templates);
        } catch (e) {
            return res.status(400).json({ error: 'Campo templates inv?lido (JSON esperado)' });
        }
    }

    // Fallback para payloads enviados como campos individuais (FormData antigo)
    if (!templates || !Array.isArray(templates)) {
        const { name, language, category, structure } = req.body;
        if (name && language && category && structure) {
            let parsedStructure = structure;
            if (typeof structure === 'string') {
                try {
                    parsedStructure = JSON.parse(structure);
                } catch (e) {
                    return res.status(400).json({ error: 'Campo structure inv?lido (JSON esperado)' });
                }
            }
            templates = [{ name, language, category, structure: parsedStructure }];
        }
    }

    if (!templates || !Array.isArray(templates)) {
      return res.status(400).json({ error: 'Templates deve ser um array' });
    }

    let headerImageUrl = null;
    if (req.file) {
        const inferredBaseUrl = `${req.protocol}://${req.get('host')}`;
        const configuredBaseUrl = process.env.PUBLIC_BASE_URL;
        // Se estiver atrás de um host público (ex: ngrok), prioriza o host real da requisição.
        // PUBLIC_BASE_URL fica útil só como override quando o host não é público (ex: localhost).
        const isLocalHost = /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(req.get('host') || '');
        const baseUrl = (!configuredBaseUrl || !isLocalHost) ? inferredBaseUrl : configuredBaseUrl;
        headerImageUrl = `${baseUrl}/uploads/${req.file.filename}`;
    }

    if (headerImageUrl) {
        broadcastLog({ type: 'info', message: `Imagem enviada: ${headerImageUrl}` });

        // A Infobip (e a Meta) precisam BAIXAR essa URL. Se nao for publica, retorna
        // "Template's example cannot be downloaded". Avisa o usuario quando o host for local/privado.
        const hostForImage = (() => { try { return new URL(headerImageUrl).hostname; } catch { return ''; } })();
        const isPrivateHost = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(hostForImage);
        if (isPrivateHost) {
            broadcastLog({
                type: 'error',
                message: `ATENCAO: a imagem esta em um endereco privado (${hostForImage}) que a Infobip NAO consegue acessar. Rode atras do ngrok ou defina PUBLIC_BASE_URL com uma URL publica https, senao o template de imagem sera rejeitado.`
            });
        }

        templates = templates.map(tpl => {
            const newTpl = cloneTemplate(tpl);
            const structure = newTpl.structure || {};
            structure.header = { format: 'IMAGE', example: headerImageUrl };
            // Templates com header de midia precisam de type MEDIA (nao TEXT).
            structure.type = 'MEDIA';
            newTpl.structure = structure;
            return newTpl;
        });
    }

    let templatesToProcess = [];

    // L?gica de C?pias
    const copyCount = parseInt(copies) || 1;

    if (copyCount > 1) {
        // Expande os templates baseados na quantidade
        templates.forEach(tpl => {
            const baseName = tpl.name;
            for (let i = 1; i <= copyCount; i++) {
                // Cria c?pia profunda do objeto template
                const newTpl = cloneTemplate(tpl);
                // Adiciona sufixo ao nome: ex nome_template_1, nome_template_2
                // Verifica se j? tem underscore no fim para evitar duplo
                newTpl.name = `${baseName}_${i}`.toLowerCase().replace(/\s+/g, '_');
                templatesToProcess.push(newTpl);
            }
        });
    } else {
        templatesToProcess = templates;
    }

    const concurrency = Math.min(
        Math.max(parseInt(process.env.TEMPLATE_CREATION_CONCURRENCY || '3', 10) || 3, 1),
        10
    );
    
    console.log(`Iniciando criacao de ${templatesToProcess.length} templates para o sender ${sender} (conta: ${req.infobip.host})...`);
    broadcastLog({
        type: 'info',
        message: `Iniciando criacao de ${templatesToProcess.length} templates para o sender ${sender} (conta: ${req.infobip.host})...`
    });

    const results = await processWithConcurrency(templatesToProcess, concurrency, async (template) => {
      try {
        // Valida??o b?sica do nome
        if (template.name) {
             template.name = template.name.toLowerCase().replace(/\s+/g, '_');
        }

        const response = await req.infobip.client.post(
            `/whatsapp/2/senders/${sender}/templates`,
            template,
            {
                headers: {
                    'Content-Type': 'application/json'
                }
            }
        );
        console.log(`Template criado: ${template.name}`);
        broadcastLog({ type: 'success', message: `Template criado: ${template.name}` });
        return { name: template.name, success: true, data: response.data };
      } catch (error) {
        const status = error.response?.status;
        const data = error.response?.data;
        const headers = error.response?.headers;
        console.error(`Erro ao criar template ${template.name}:`, JSON.stringify({
            status,
            data,
            message: error.message
        }, null, 2));
        broadcastLog({
            type: 'error',
            message: `Erro ao criar template ${template.name}: ${data ? JSON.stringify(data) : error.message}`
        });
        return {
            name: template.name,
            success: false,
            error: data || error.message
        };
      }
    });

    res.json({ processed: results.length, results, headerImageUrl });
  } catch (error) {
        broadcastLog({ type: 'error', message: `Erro ao processar fila: ${error.message}` });
    res.status(500).json({ error: error.message });
  }
});


// ============================================================
// --- Aba Saude: qualidade dos senders e dos templates ---
// So LEITURA na Infobip: nada aqui cria, altera ou apaga nada.
// ============================================================

function soDigitos(valor) {
    return String(valor || '').replace(/\D+/g, '');
}

// Consulta um bloco de senders. Se a Infobip recusar o bloco (400), tenta um por um,
// para um numero invalido nao derrubar o resultado dos outros.
async function consultarQualidade(client, bloco) {
    try {
        const r = await client.get(`/whatsapp/1/senders/quality?senders=${bloco.join(',')}`);
        return { results: r.data?.results || [], errors: [] };
    } catch (e) {
        if (e.response?.status === 400 && bloco.length > 1) {
            const results = [];
            const errors = [];
            for (const sender of bloco) {
                const parcial = await consultarQualidade(client, [sender]);
                results.push(...parcial.results);
                errors.push(...parcial.errors);
            }
            return { results, errors };
        }
        return {
            results: [],
            errors: [{ senders: bloco, status: e.response?.status || null, error: e.response?.data || e.message }]
        };
    }
}

// GET /api/health/senders?senders=5519...,5521...
// Sem ?senders, usa os senders que o app ja conhece (cache da conta escolhida na tela).
app.get('/api/health/senders', internalAuth, withInfobipAccount, async (req, res) => {
    let senders = String(req.query.senders || '').split(',').map(soDigitos).filter(Boolean);
    if (!senders.length) {
        senders = readSenderCache(req.infobip).map(s => soDigitos(s.phoneNumber)).filter(Boolean);
    }
    senders = [...new Set(senders)].filter(s => s.length <= 15);

    if (!senders.length) {
        return res.json({ total: 0, results: [], errors: [], message: 'Nenhum sender conhecido. Clique em Atualizar na aba Templates primeiro.' });
    }

    const TAMANHO_BLOCO = 20; // a doc da Infobip nao diz o maximo por chamada
    const results = [];
    const errors = [];
    for (let i = 0; i < senders.length; i += TAMANHO_BLOCO) {
        const parcial = await consultarQualidade(req.infobip.client, senders.slice(i, i + TAMANHO_BLOCO));
        results.push(...parcial.results);
        errors.push(...parcial.errors);
    }

    res.json({ checkedAt: new Date().toISOString(), total: results.length, results, errors });
});

// GET /api/health/templates?sender=5519...
// Lista os templates do sender com status, categoria e qualidade.
app.get('/api/health/templates', internalAuth, withInfobipAccount, async (req, res) => {
    const sender = soDigitos(req.query.sender);
    if (!sender || sender.length > 15) {
        return res.status(400).json({ error: 'Informe ?sender= com o numero do sender (so digitos).' });
    }
    try {
        const r = await req.infobip.client.get(`/whatsapp/2/senders/${sender}/templates`);
        const templates = (r.data?.templates || [])
            .map(t => ({
                id: t.id,
                name: t.name,
                language: t.language,
                status: t.status,
                category: t.category,
                quality: t.quality || 'UNKNOWN',
                createdAt: t.createdAt || null,
                lastUpdatedAt: t.lastUpdatedAt || null
            }))
            // ordem natural: recep_2 antes de recep_10
            .sort((a, b) => String(a.name).localeCompare(String(b.name), 'pt-BR', { numeric: true }));
        res.json({ sender, checkedAt: new Date().toISOString(), total: templates.length, templates });
    } catch (e) {
        res.status(e.response?.status || 500).json({ error: e.response?.data || e.message });
    }
});
/* 
// Rota antiga da Meta (Desativada para evitar erros de variáveis não definidas)
// Caso precise usar diretamente a API da Meta/Graph API no futuro, descomente e configure META_ACCESS_TOKEN
app.post('/api/templates/meta', async (req, res) => {
    // ...
});
*/

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
  console.log(`Servidor rodando em http://localhost:${PORT}`);
});

