require("dotenv").config();

const express = require("express");
const session = require("express-session");
const cookieParser = require("cookie-parser");
const cors = require("cors");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const { execFile } = require("child_process");

const app = express();

const PORT = process.env.PORT || 4000;
const APP_URL = process.env.APP_URL || `http://localhost:${PORT}`;
const DB_PATH = path.join(__dirname, "data", "db.json");
const OUTPUT_DIR = path.join(__dirname, "outputs");

app.use(cors({ origin: APP_URL, credentials: true }));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
app.use(
  session({
    name: "mature_session",
    secret: process.env.SESSION_SECRET || "dev_secret_change_me",
    resave: false,
    saveUninitialized: false,
    cookie: {
      httpOnly: true,
      sameSite: "lax",
      secure: false
    }
  })
);

app.use(express.static(path.join(__dirname, "public")));
app.use("/outputs", express.static(OUTPUT_DIR));

function readDB() {
  if (!fs.existsSync(DB_PATH)) {
    return { users: [], payments: [], audioJobs: [] };
  }
  return JSON.parse(fs.readFileSync(DB_PATH, "utf8"));
}

function writeDB(db) {
  fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2), "utf8");
}

function randomId(prefix) {
  return `${prefix}_${crypto.randomBytes(10).toString("hex")}`;
}

function nowISO() {
  return new Date().toISOString();
}

function addDays(date, days) {
  const result = new Date(date);
  result.setDate(result.getDate() + Number(days));
  return result;
}

function isPremium(user) {
  if (!user || !user.planExpiredAt) return false;
  return new Date(user.planExpiredAt).getTime() > Date.now();
}

function getCurrentUser(req) {
  const db = readDB();
  if (!req.session.userId) return null;
  return db.users.find((u) => u.id === req.session.userId) || null;
}

function requireLogin(req, res, next) {
  const user = getCurrentUser(req);
  if (!user) {
    return res.status(401).json({
      error: "Belum login. Klik Login Discord dulu, atau buka /api/demo-login untuk mode demo lokal."
    });
  }
  req.user = user;
  next();
}

function getMidtransBaseUrl() {
  return process.env.MIDTRANS_IS_PRODUCTION === "true"
    ? "https://app.midtrans.com"
    : "https://app.sandbox.midtrans.com";
}

async function createMidtransTransaction({ orderId, amount, username, email }) {
  const serverKey = process.env.MIDTRANS_SERVER_KEY;

  if (!serverKey) {
    return {
      token: "DEMO_TOKEN_NO_MIDTRANS_KEY",
      redirect_url: `${APP_URL}/payment-success.html?order_id=${encodeURIComponent(orderId)}`
    };
  }

  const body = {
    transaction_details: {
      order_id: orderId,
      gross_amount: amount
    },
    customer_details: {
      first_name: username || "Customer",
      email: email || "customer@example.com"
    },
    enabled_payments: ["qris", "gopay", "bank_transfer"],
    callbacks: {
      finish: `${APP_URL}/payment-success.html?order_id=${encodeURIComponent(orderId)}`
    }
  };

  const auth = Buffer.from(`${serverKey}:`).toString("base64");
  const response = await fetch(`${getMidtransBaseUrl()}/snap/v1/transactions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Basic ${auth}`
    },
    body: JSON.stringify(body)
  });

  const data = await response.json();

  if (!response.ok) {
    console.error("Midtrans error:", data);
    throw new Error(data.status_message || "Gagal membuat transaksi Midtrans.");
  }

  return data;
}

function verifyMidtransSignature(body) {
  const serverKey = process.env.MIDTRANS_SERVER_KEY || "";
  const signatureInput = `${body.order_id}${body.status_code}${body.gross_amount}${serverKey}`;
  const signature = crypto.createHash("sha512").update(signatureInput).digest("hex");
  return signature === body.signature_key;
}

function activatePlan({ orderId, transactionStatus }) {
  const db = readDB();
  const payment = db.payments.find((p) => p.orderId === orderId);
  if (!payment) return { ok: false, message: "Payment tidak ditemukan." };

  payment.status = transactionStatus;
  payment.paidAt = nowISO();

  const user = db.users.find((u) => u.id === payment.userId);
  if (!user) return { ok: false, message: "User tidak ditemukan." };

  const baseDate = isPremium(user) ? new Date(user.planExpiredAt) : new Date();
  user.plan = "premium";
  user.planExpiredAt = addDays(baseDate, payment.planDays).toISOString();
  user.updatedAt = nowISO();

  writeDB(db);
  return { ok: true, user, payment };
}

/* =====================
   DISCORD LOGIN
===================== */

app.get("/auth/discord", (req, res) => {
  const clientId = process.env.DISCORD_CLIENT_ID;
  const redirectUri = process.env.DISCORD_REDIRECT_URI;

  if (!clientId || !redirectUri) {
    return res.send(`
      <h2>Discord belum disetting.</h2>
      <p>Isi DISCORD_CLIENT_ID dan DISCORD_REDIRECT_URI di file .env.</p>
      <p>Untuk coba lokal tanpa Discord, buka: <a href="/api/demo-login">/api/demo-login</a></p>
    `);
  }

  const params = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "identify email"
  });

  res.redirect(`https://discord.com/oauth2/authorize?${params.toString()}`);
});

app.get("/auth/discord/callback", async (req, res) => {
  try {
    const code = req.query.code;
    if (!code) return res.status(400).send("Code Discord tidak ada.");

    const tokenResponse = await fetch("https://discord.com/api/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: process.env.DISCORD_CLIENT_ID,
        client_secret: process.env.DISCORD_CLIENT_SECRET,
        grant_type: "authorization_code",
        code,
        redirect_uri: process.env.DISCORD_REDIRECT_URI
      })
    });

    const tokenData = await tokenResponse.json();
    if (!tokenResponse.ok) {
      console.error(tokenData);
      return res.status(400).send("Gagal mengambil token Discord.");
    }

    const userResponse = await fetch("https://discord.com/api/users/@me", {
      headers: {
        Authorization: `${tokenData.token_type} ${tokenData.access_token}`
      }
    });

    const discordUser = await userResponse.json();
    if (!userResponse.ok) {
      console.error(discordUser);
      return res.status(400).send("Gagal mengambil data user Discord.");
    }

    const db = readDB();
    let user = db.users.find((u) => u.discordId === discordUser.id);

    if (!user) {
      user = {
        id: randomId("usr"),
        discordId: discordUser.id,
        username: discordUser.username,
        email: discordUser.email || "",
        avatar: discordUser.avatar || "",
        plan: "free",
        planExpiredAt: null,
        createdAt: nowISO(),
        updatedAt: nowISO()
      };
      db.users.push(user);
    } else {
      user.username = discordUser.username;
      user.email = discordUser.email || user.email;
      user.avatar = discordUser.avatar || user.avatar;
      user.updatedAt = nowISO();
    }

    writeDB(db);
    req.session.userId = user.id;

    res.redirect("/dashboard.html");
  } catch (error) {
    console.error(error);
    res.status(500).send("Server error saat login Discord.");
  }
});

app.get("/api/demo-login", (req, res) => {
  if (process.env.DEMO_MODE !== "true") {
    return res.status(403).send("Demo mode dimatikan.");
  }

  const db = readDB();
  let user = db.users.find((u) => u.discordId === "demo_user");

  if (!user) {
    user = {
      id: randomId("usr"),
      discordId: "demo_user",
      username: "Demo User",
      email: "demo@example.com",
      avatar: "",
      plan: "free",
      planExpiredAt: null,
      createdAt: nowISO(),
      updatedAt: nowISO()
    };
    db.users.push(user);
    writeDB(db);
  }

  req.session.userId = user.id;
  res.redirect("/dashboard.html");
});

app.post("/auth/logout", (req, res) => {
  req.session.destroy(() => {
    res.json({ ok: true });
  });
});

app.get("/api/me", (req, res) => {
  const user = getCurrentUser(req);
  res.json({ user, premium: isPremium(user) });
});

/* =====================
   PAYMENT
===================== */

app.post("/api/payments/create", requireLogin, async (req, res) => {
  try {
    const planDays = Number(req.body.planDays);
    const priceMap = {
      7: 85000,
      30: 180000
    };

    if (!priceMap[planDays]) {
      return res.status(400).json({ error: "Paket tidak valid. Pilih 7 atau 30 hari." });
    }

    const orderId = `ORDER-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
    const amount = priceMap[planDays];

    const midtrans = await createMidtransTransaction({
      orderId,
      amount,
      username: req.user.username,
      email: req.user.email
    });

    const db = readDB();
    db.payments.push({
      id: randomId("pay"),
      userId: req.user.id,
      orderId,
      planDays,
      amount,
      status: "pending",
      snapToken: midtrans.token,
      redirectUrl: midtrans.redirect_url,
      createdAt: nowISO(),
      paidAt: null
    });

    writeDB(db);

    res.json({
      ok: true,
      orderId,
      snapToken: midtrans.token,
      redirectUrl: midtrans.redirect_url
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: error.message || "Gagal membuat pembayaran." });
  }
});

app.post("/api/payments/midtrans-webhook", (req, res) => {
  try {
    const body = req.body;

    if (process.env.MIDTRANS_SERVER_KEY && !verifyMidtransSignature(body)) {
      return res.status(403).json({ error: "Signature Midtrans tidak valid." });
    }

    const status = body.transaction_status;
    const orderId = body.order_id;

    const paidStatuses = ["settlement", "capture"];

    if (paidStatuses.includes(status)) {
      const result = activatePlan({ orderId, transactionStatus: status });
      return res.json({ ok: true, activated: result.ok });
    }

    const db = readDB();
    const payment = db.payments.find((p) => p.orderId === orderId);
    if (payment) {
      payment.status = status || "unknown";
      payment.updatedAt = nowISO();
      writeDB(db);
    }

    res.json({ ok: true });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Webhook error." });
  }
});

app.get("/api/payments/status/:orderId", requireLogin, (req, res) => {
  const db = readDB();
  const payment = db.payments.find(
    (p) => p.orderId === req.params.orderId && p.userId === req.user.id
  );

  if (!payment) return res.status(404).json({ error: "Payment tidak ditemukan." });

  res.json({ payment });
});

/* Untuk demo lokal tanpa Midtrans key.
   Setelah klik pembayaran fake, halaman payment-success akan memanggil endpoint ini.
*/
app.post("/api/payments/demo-success", requireLogin, (req, res) => {
  if (process.env.DEMO_MODE !== "true") {
    return res.status(403).json({ error: "Demo mode dimatikan." });
  }

  const orderId = req.body.orderId;
  const result = activatePlan({ orderId, transactionStatus: "settlement" });
  res.json(result);
});

/* =====================
   AUDIO CONVERT
===================== */

app.post("/api/audio/convert", requireLogin, (req, res) => {
  const user = req.user;

  if (!isPremium(user)) {
    const db = readDB();
    const userJobs = db.audioJobs.filter((j) => j.userId === user.id);

    if (userJobs.length >= 3) {
      return res.status(403).json({
        error: "Paket Free hanya boleh 3 convert demo. Upgrade ke premium."
      });
    }
  }

  const { sourceUrl, speed = 1, amplify = 0, maxDuration = 60 } = req.body;

  if (!sourceUrl) {
    return res.status(400).json({ error: "sourceUrl wajib diisi." });
  }

  const db = readDB();
  const job = {
    id: randomId("job"),
    userId: user.id,
    sourceUrl,
    speed: Number(speed),
    amplify: Number(amplify),
    maxDuration: Number(maxDuration),
    status: "queued",
    outputFile: null,
    errorMessage: null,
    createdAt: nowISO(),
    completedAt: null
  };

  db.audioJobs.push(job);
  writeDB(db);

  processAudioJob(job.id);

  res.json({ ok: true, job });
});

app.get("/api/audio/jobs", requireLogin, (req, res) => {
  const db = readDB();
  const jobs = db.audioJobs
    .filter((j) => j.userId === req.user.id)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

  res.json({ jobs });
});

app.get("/api/audio/jobs/:id", requireLogin, (req, res) => {
  const db = readDB();
  const job = db.audioJobs.find((j) => j.id === req.params.id && j.userId === req.user.id);
  if (!job) return res.status(404).json({ error: "Job tidak ditemukan." });
  res.json({ job });
});

function processAudioJob(jobId) {
  const db = readDB();
  const job = db.audioJobs.find((j) => j.id === jobId);
  if (!job) return;

  job.status = "processing";
  writeDB(db);

  const outputName = `${job.id}.mp3`;
  const outputPath = path.join(OUTPUT_DIR, outputName);
  const ffmpegPath = process.env.FFMPEG_PATH || "ffmpeg";

  const speed = Math.max(0.5, Math.min(Number(job.speed) || 1, 3));
  const amplify = Number(job.amplify) || 0;
  const maxDuration = Math.max(1, Math.min(Number(job.maxDuration) || 60, 400));

  const audioFilter = `atempo=${speed},volume=${amplify}dB`;

  const args = [
    "-y",
    "-i", job.sourceUrl,
    "-t", String(maxDuration),
    "-vn",
    "-filter:a", audioFilter,
    "-codec:a", "libmp3lame",
    "-b:a", "128k",
    outputPath
  ];

  execFile(ffmpegPath, args, { timeout: 10 * 60 * 1000 }, (error) => {
    const fresh = readDB();
    const freshJob = fresh.audioJobs.find((j) => j.id === jobId);
    if (!freshJob) return;

    if (error) {
      /* Biar pemula tetap bisa coba alur dashboard tanpa install ffmpeg.
         Kalau ffmpeg gagal, sistem membuat file dummy. Untuk produksi, hapus fallback ini.
      */
      const demoText = `Demo output for ${job.sourceUrl}\nInstall FFmpeg for real conversion.\n`;
      const demoFile = `${job.id}.txt`;
      fs.writeFileSync(path.join(OUTPUT_DIR, demoFile), demoText, "utf8");

      freshJob.status = "completed";
      freshJob.outputFile = `/outputs/${demoFile}`;
      freshJob.errorMessage = `FFmpeg gagal atau belum terinstall. Demo file dibuat. Detail: ${error.message}`;
      freshJob.completedAt = nowISO();
      writeDB(fresh);
      return;
    }

    freshJob.status = "completed";
    freshJob.outputFile = `/outputs/${outputName}`;
    freshJob.completedAt = nowISO();
    writeDB(fresh);
  });
}

/* =====================
   FALLBACK PAGE
===================== */

app.get("*", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.listen(PORT, () => {
  console.log(`Mature Studio Fullstack Starter running at ${APP_URL}`);
});
