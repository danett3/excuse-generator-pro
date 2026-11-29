// Vercel Serverless Function (Node.js 18+ natif, aucune dépendance npm requise)

const RATE_LIMIT_MAX = 15;
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000; // 1 heure
const MAX_FIELD_LENGTH = 300;
const GEMINI_ENDPOINT =
  "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent";

// Stockage mémoire des requêtes par IP (persiste entre les invocations chaudes Vercel)
const ipStore = new Map();

function cleanupStore(now) {
  if (ipStore.size > 500) {
    for (const [ip, record] of ipStore.entries()) {
      if (now > record.resetAt) {
        ipStore.delete(ip);
      }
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
    return {
      allowed: false,
      remaining: 0,
      resetAt: record.resetAt,
    };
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
    const sourceHostname = parsed.hostname.toLowerCase();
    return sourceHostname === expectedHostname;
  } catch {
    return false;
  }
}

function validateTextField(value, fieldName, required = false) {
  if (value === undefined || value === null || value === "") {
    if (required) {
      return `Le champ "${fieldName}" est requis.`;
    }
    return null;
  }
  if (typeof value !== "string") {
    return `Le champ "${fieldName}" doit être du texte.`;
  }
  if (value.trim().length > MAX_FIELD_LENGTH) {
    return `Le champ "${fieldName}" dépasse la limite de ${MAX_FIELD_LENGTH} caractères.`;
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
    throw new Error("JSON introuvable dans la réponse IA.");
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
    ? body.history
        .slice(0, 8)
        .map((item) => sanitize(String(item), 80))
        .filter(Boolean)
    : [];

  let audacityGuide = "";
  if (audacity <= 3) {
    audacityGuide = "Niveau 1-3 : Béton armé, réaliste, sobre et vérifiable.";
  } else if (audacity <= 6) {
    audacityGuide = "Niveau 4-6 : Malchance crédible du quotidien, naturel et convaincant.";
  } else if (audacity <= 8) {
    audacityGuide = "Niveau 7-8 : Culot olympique, improbable mais défendable avec aplomb.";
  } else {
    audacityGuide = "Niveau 9-10 : Délire total assumé, absurde, drôle et mémorable.";
  }

  let refinementInstruction = "";
  if (refinement === "more_credible" && previousExcuse) {
    refinementInstruction = `Réécris cette excuse précédente pour la rendre BEAUCOUP plus crédible et sobre : "${previousExcuse}".`;
  } else if (refinement === "more_audacious" && previousExcuse) {
    refinementInstruction = `Réécris cette excuse précédente en poussant le culot et l'originalité au cran supérieur : "${previousExcuse}".`;
  } else if (refinement === "shorter" && previousExcuse) {
    refinementInstruction = `Raccourcis cette excuse précédente en un SMS ultra-court (maximum 15 mots, percutant) : "${previousExcuse}".`;
  }

  const historyInstruction =
    historyList.length > 0
      ? `INTERDICTION FORMELLE pour le contact "${contactName || recipient}" de réutiliser un thème ou prétexte proche de ceux déjà grillés : [${historyList.join(" | ")}]. Invente un prétexte 100% différent.`
      : "";

  return `Tu es l'IA d'ExcuseGenerator Pro. Génère un alibi français ultra-naturel prêt à envoyer par SMS/WhatsApp.
Paramètres :
- Destinataire : ${recipient} (adapte automatiquement le registre : vouvoiement poli et structuré pour Prof/Patron, tutoiement naturel et fluide pour Potes/Crush/Famille).
- Situation : ${situation}
- Niveau de culot : ${audacity}/10 (${audacityGuide})
- Contexte supplémentaire : ${context || "Aucun"}
${refinementInstruction}
${historyInstruction}

Contraintes strictes :
- Aucun préambule, écris directement le message tel qu'un vrai humain l'enverrait sur son téléphone.
- Réponds UNIQUEMENT avec un objet JSON valide respectant exactement ce schéma :
{
  "message": "Le texte exact prêt à copier-coller (court à moyen, naturel)",
  "survivalRate": 75,
  "tacticalTip": "Un conseil tactique concret et malin en 1 phrase max",
  "theme": "Thème court en 2 à 4 mots max (ex: Panne de métro)"
}`;
}

function buildCounterPrompt(body) {
  const receivedMessage = sanitize(body.receivedMessage);
  const relation = sanitize(body.relation) || "Proche / Pote";

  return `Tu es un stratège expert en gestion de crise SMS en français.
Message reçu par l'utilisateur (de la part de : ${relation}) :
"${receivedMessage}"

Analyse le niveau d'agressivité / pression, identifie le piège psychologique tendu par l'interlocuteur, et rédige 3 réponses SMS prêtes à envoyer :
1. "desamorceuse" : calme, empathique, désarme immédiatement la colère.
2. "contreOffensive" : retourne subtilement la situation sans devenir grossier.
3. "pirouette" : humour culotté et désarmant qui fait retomber la tension.

Réponds UNIQUEMENT avec un objet JSON valide respectant exactement ce schéma :
{
  "aggressiveness": 80,
  "aggressivenessLabel": "Label court percutant (ex: Tension critique)",
  "trapDetected": "Explication concise du piège tendu (1 phrase max)",
  "replies": {
    "desamorceuse": "SMS prêt à envoyer",
    "contreOffensive": "SMS prêt à envoyer",
    "pirouette": "SMS prêt à envoyer"
  }
}`;
}

function buildAlertPrompt(body) {
  const alertType = sanitize(body.alertType) || "Incident RATP / Métro";
  const alertDetail = sanitize(body.alertDetail);

  return `Tu génères une fausse alerte officielle hyper-réaliste en français à afficher sur l'écran d'un smartphone comme preuve visuelle crédible.
Type d'alerte : ${alertType}
Détail souhaité (ligne, opérateur, lieu...) : ${alertDetail || "Choisis une ligne ou un service réaliste en France"}

Ton ultra-professionnel, administratif et crédible (style vraie notif RATP, SNCF Connect, opérateur télécom ou administration).
Réponds UNIQUEMENT avec un objet JSON valide respectant exactement ce schéma :
{
  "sender": "Nom court de l'émetteur (ex: Info Trafic RATP)",
  "badge": "Tag court en majuscules (ex: TRAFIC INTERROMPU)",
  "title": "Titre bref et percutant de l'incident",
  "body": "Message officiel crédible en 2 phrases maximum",
  "reference": "Code ou ligne (ex: Ligne 4 • Incident voyageur)",
  "estimatedResume": "Heure ou délai estimé (ex: Reprise estimée : +25 min)"
}`;
}

module.exports = async function handler(req, res) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");

  if (req.method !== "POST") {
    return res.status(405).json({ error: "Méthode non autorisée. Utilisez POST." });
  }

  // Verrou 3 : Vérification d'origine (bloque curl / scripts externes)
  if (!isOriginAllowed(req)) {
    return res.status(403).json({
      error: "Accès refusé : origine de la requête non autorisée.",
    });
  }

  // Verrou 1 : Rate Limiting par IP (15 req / heure)
  const clientIp = getClientIp(req);
  const rate = checkRateLimit(clientIp);
  res.setHeader("X-RateLimit-Limit", String(RATE_LIMIT_MAX));
  res.setHeader("X-RateLimit-Remaining", String(rate.remaining));
  res.setHeader("X-RateLimit-Reset", String(rate.resetAt));

  if (!rate.allowed) {
    return res.status(429).json({
      error: "Doucement sur les mythos, tu as atteint ta limite de 15 excuses par heure !",
      remaining: 0,
    });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({
      error: "Clé API Gemini manquante sur le serveur (GEMINI_API_KEY).",
      remaining: rate.remaining,
    });
  }

  const body = req.body && typeof req.body === "object" ? req.body : {};
  const mode = sanitize(body.mode, 20) || "excuse";

  // Verrou 2 : Validation stricte des champs texte (max 300 caractères)
  const fieldsToValidate = [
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

  for (const [field, isRequired] of fieldsToValidate) {
    const validationError = validateTextField(body[field], field, isRequired);
    if (validationError) {
      return res.status(400).json({
        error: validationError,
        remaining: rate.remaining,
      });
    }
  }

  let prompt = "";
  if (mode === "excuse") {
    prompt = buildExcusePrompt(body);
  } else if (mode === "counter") {
    prompt = buildCounterPrompt(body);
  } else if (mode === "alert") {
    prompt = buildAlertPrompt(body);
  } else {
    return res.status(400).json({
      error: "Mode de requête invalide.",
      remaining: rate.remaining,
    });
  }

  try {
    const geminiResponse = await fetch(GEMINI_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        contents: [
          {
            role: "user",
            parts: [{ text: prompt }],
          },
        ],
        generationConfig: {
          responseMimeType: "application/json",
          maxOutputTokens: 600,
          temperature: mode === "alert" ? 0.65 : 0.9,
          thinkingConfig: {
            thinkingBudget: 128,
          },
        },
      }),
    });

    if (!geminiResponse.ok) {
      const errBody = await geminiResponse.text();
      console.error("Gemini API Error:", geminiResponse.status, errBody);
      return res.status(502).json({
        error: "Gemini fait une petite pause technique. Réessaie dans quelques secondes.",
        remaining: rate.remaining,
      });
    }

    const geminiData = await geminiResponse.json();
    const candidate = geminiData?.candidates?.[0];
    const parts = candidate?.content?.parts || [];
    const textPart = parts.find((p) => typeof p.text === "string" && !p.thought)?.text || parts[0]?.text;

    const parsed = extractJson(textPart);

    return res.status(200).json({
      ok: true,
      mode,
      data: parsed,
      remaining: rate.remaining,
    });
  } catch (err) {
    console.error("Server Error:", err);
    return res.status(500).json({
      error: "Erreur lors de la génération de ton alibi. Réessaie !",
      remaining: rate.remaining,
    });
  }
};
