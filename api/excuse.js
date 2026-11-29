// Vercel Serverless Function avec bascule automatique anti-saturation

const RATE_LIMIT_MAX = 15;
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;
const MAX_FIELD_LENGTH = 300;

const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/models/";
const GEMINI_MODELS = [
  "gemini-3.8-flash",
  "gemini-2.5-flash",
  "gemini-3.8-pro",
];

const ipStore = new Map();

function cleanupStore(now) {
  if (ipStore.size > 500) {
    for (const [ip, record] of ipStore.entries()) {
      if (now > record.resetAt) ipStore.delete(ip);
    }
  }
}

function getClientIp(req) {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.length > 0) {
    return forwarded.split(",")[0].trim();
  }
  return req.headers["x-real-ip"] || req.socket?.remoteAddress || "unknown";
}

function checkRateLimit(ip) {
  const now = Date.now();
  cleanupStore(now);

  let record = ipStore.get(ip);
  if (!record || now > record.resetAt) {
    record = { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS };
  }

  if (record.count >= RATE_LIMIT_MAX) {
    ipStore.set(ip, record);
    return { allowed: false, remaining: 0, resetAt: record.resetAt };
  }

  record.count += 1;
  ipStore.set(ip, record);
  return {
    allowed: true,
    remaining: Math.max(0, RATE_LIMIT_MAX - record.count),
    resetAt: record.resetAt,
  };
}

function isOriginAllowed(req) {
  const hostHeader = (req.headers["x-forwarded-host"] || req.headers.host || "")
    .split(",")[0]
    .trim()
    .toLowerCase();

  if (!hostHeader) return false;
  const expectedHostname = hostHeader.split(":")[0];

  const sourceHeader = req.headers.origin || req.headers.referer;
  if (!sourceHeader) return false;

  try {
    const parsed = new URL(sourceHeader);
    return parsed.hostname.toLowerCase() === expectedHostname;
  } catch {
    return false;
  }
}

function validateTextField(value, fieldName, required = false) {
  if (value === undefined || value === null || value === "") {
    return required ? 'Le champ "' + fieldName + '" est requis.' : null;
  }
  if (typeof value !== "string") {
    return 'Le champ "' + fieldName + '" doit être du texte.';
  }
  if (value.trim().length > MAX_FIELD_LENGTH) {
    return 'Le champ "' + fieldName + '" dépasse ' + MAX_FIELD_LENGTH + " caractères.";
  }
  return null;
}

function sanitize(str, maxLen = MAX_FIELD_LENGTH) {
  if (typeof str !== "string") return "";
  return str.trim().slice(0, maxLen);
}

function extractJson(rawText) {
  if (!rawText || typeof rawText !== "string") {
    throw new Error("Réponse vide de Gemini.");
  }
  const cleaned = rawText
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();

  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end === -1 || end < start) {
    throw new Error("Format JSON incomplet renvoyé par l'IA.");
  }
  return JSON.parse(cleaned.slice(start, end + 1));
}

function buildExcusePrompt(body) {
  const recipient = sanitize(body.recipient) || "Potes / Soirée";
  const situation = sanitize(body.situation) || "Retard";
  const audacity = Math.min(10, Math.max(1, Number(body.audacity) || 5));
  const context = sanitize(body.context);
  const refinement = sanitize(body.refinement, 40);
  const previousExcuse = sanitize(body.previousExcuse);
  const contactName = sanitize(body.contactName, 60);

  const historyList = Array.isArray(body.history)
    ? body.history.slice(0, 6).map((item) => sanitize(String(item), 60)).filter(Boolean)
    : [];

  let refineLine = "";
  if (refinement === "more_credible" && previousExcuse) {
    refineLine = 'Réécris en beaucoup plus crédible et sobre : "' + previousExcuse + '".';
  } else if (refinement === "more_audacious" && previousExcuse) {
    refineLine = 'Réécris avec beaucoup plus de culot et d\'originalité : "' + previousExcuse + '".';
  } else if (refinement === "shorter" && previousExcuse) {
    refineLine = 'Raccourcis en un SMS de 12 mots max : "' + previousExcuse + '".';
  }

  const banLine =
    historyList.length > 0
      ? "Interdit pour " + (contactName || recipient) + " : [" + historyList.join(", ") + "]."
      : "";

  return (
    "Génère un SMS d'excuse en français naturel (vouvoiement si Prof/Patron/CPE, tutoiement si Potes/Crush/Famille).\n" +
    "Cible: " + recipient + " | Situation: " + situation + " | Culot: " + audacity + "/10 | Détail: " + (context || "Aucun") + "\n" +
    refineLine + "\n" +
    banLine + "\n" +
    "Réponds UNIQUEMENT en JSON compact (sans markdown) avec ce schéma exact :\n" +
    '{"message":"SMS prêt à envoyer (2 phrases max)","survivalRate":78,"tacticalTip":"Conseil malin en 12 mots max","theme":"Thème en 3 mots"}'
  );
}

function buildCounterPrompt(body) {
  const receivedMessage = sanitize(body.receivedMessage);
  const relation = sanitize(body.relation) || "Pote";

  return (
    'Analyse ce SMS reçu de "' + relation + '" : "' + receivedMessage + '".\n' +
    "Réponds UNIQUEMENT en JSON compact (sans markdown) avec ce schéma exact :\n" +
    '{"aggressiveness":80,"aggressivenessLabel":"Label court","trapDetected":"Piège en 12 mots max","replies":{"desamorceuse":"SMS calme et empathique","contreOffensive":"SMS qui retourne la situation","pirouette":"SMS humour culotté"}}'
  );
}

function buildAlertPrompt(body) {
  const alertType = sanitize(body.alertType) || "Alerte RATP";
  const alertDetail = sanitize(body.alertDetail);

  return (
    "Génère une alerte smartphone française crédible (" + alertType + ", détail: " + (alertDetail || "ligne standard") + ").\n" +
    "Réponds UNIQUEMENT en JSON compact (sans markdown) avec ce schéma exact :\n" +
    '{"sender":"Info Trafic RATP","badge":"TRAFIC INTERROMPU","title":"Titre court","body":"Message officiel crédible en 2 phrases courtes.","reference":"Ligne / Code","estimatedResume":"Reprise estimée : +25 min"}'
  );
}

async function callGeminiWithFallback(apiKey, prompt) {
  let lastErrorMsg = "Serveurs Gemini momentanément surchargés.";

  for (const model of GEMINI_MODELS) {
    const endpoint = GEMINI_BASE_URL + model + ":generateContent";
    const isGemini3 = model.startsWith("gemini-3");

    const generationConfig = {
      responseMimeType: "application/json",
      maxOutputTokens: 600,
    };

    if (isGemini3) {
      generationConfig.thinkingConfig = { thinkingLevel: "low" };
    } else {
      generationConfig.thinkingConfig = { thinkingBudget: 0 };
    }

    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig,
      }),
    });

    if (response.ok) {
      const geminiData = await response.json();
      const parts = geminiData?.candidates?.[0]?.content?.parts || [];
      const textPart =
        parts.find((p) => typeof p.text === "string" && !p.thought)?.text ||
        parts.map((p) => p.text || "").join("");

      return extractJson(textPart);
    }

    const errJson = await response.json().catch(() => null);
    lastErrorMsg = errJson?.error?.message || "Code HTTP " + response.status;
    console.warn("Modèle " + model + " indisponible (" + response.status + ") : " + lastErrorMsg);

    if (response.status === 400 || response.status === 403) {
      break;
    }
  }

  throw new Error(lastErrorMsg);
}

module.exports = async function handler(req, res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Méthode non autorisée." });
  }

  if (!isOriginAllowed(req)) {
    return res.status(403).json({ error: "Origine de la requête non autorisée." });
  }

  const clientIp = getClientIp(req);
  const rate = checkRateLimit(clientIp);
  res.setHeader("X-RateLimit-Limit", String(RATE_LIMIT_MAX));
  res.setHeader("X-RateLimit-Remaining", String(rate.remaining));

  if (!rate.allowed) {
    return res.status(429).json({
      error: "Doucement sur les mythos, tu as atteint ta limite de 15 excuses par heure !",
      remaining: 0,
    });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({
      error: "Variable GEMINI_API_KEY manquante dans Vercel.",
      remaining: rate.remaining,
    });
  }

  const body = req.body && typeof req.body === "object" ? req.body : {};
  const mode = sanitize(body.mode, 20) || "excuse";

  const fields = [
    ["recipient", false],
    ["situation", false],
    ["context", false],
    ["previousExcuse", false],
    ["contactName", false],
    ["receivedMessage", mode === "counter"],
    ["relation", false],
    ["alertType", false],
    ["alertDetail", false],
  ];

  for (const [field, isRequired] of fields) {
    const err = validateTextField(body[field], field, isRequired);
    if (err) {
      return res.status(400).json({ error: err, remaining: rate.remaining });
    }
  }

  let prompt = "";
  if (mode === "excuse") prompt = buildExcusePrompt(body);
  else if (mode === "counter") prompt = buildCounterPrompt(body);
  else if (mode === "alert") prompt = buildAlertPrompt(body);
  else return res.status(400).json({ error: "Mode invalide.", remaining: rate.remaining });

  try {
    const parsed = await callGeminiWithFallback(apiKey, prompt);
    return res.status(200).json({
      ok: true,
      mode,
      data: parsed,
      remaining: rate.remaining,
    });
  } catch (err) {
    return res.status(502).json({
      error: "Erreur Google API : " + err.message,
      remaining: rate.remaining,
    });
  }
};
