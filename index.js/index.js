const { Client, GatewayIntentBits, Events } = require("discord.js");
const http = require("http");

// ----- ENV / CONFIG ----------------------------------------------------------
const TOKEN = process.env.DISCORD_TOKEN;
const PORT = parseInt(process.env.PORT || "3000", 10);

// .trim() defends against accidental whitespace in Railway env vars -- a
// trailing space silently breaks role.cache.has() because the IDs no longer
// match, which is one of the easiest ways to get "sometimes it works".
const FREE_MEMBER_ROLE_ID = (process.env.FREE_MEMBER_ROLE_ID || "").trim();
const STUDENT_ROLE_ID     = (process.env.STUDENT_ROLE_ID     || "").trim();
const VIP_ROLE_ID         = (process.env.VIP_ROLE_ID         || "").trim();
const TEACHER_ROLE_ID     = (process.env.TEACHER_ROLE_ID     || "").trim();
const MOD_ROLE_ID         = (process.env.MOD_ROLE_ID         || "").trim();

// How often to run a full safety sweep across every member (ms). Shorter than
// before so missed events get reconciled faster. Override with SWEEP_MINUTES.
const SWEEP_INTERVAL_MS =
  parseInt(process.env.SWEEP_MINUTES || "5", 10) * 60 * 1000;

// Any role in this list will remove Free Member
const BLOCKING_FREE_MEMBER_ROLE_IDS = [
  STUDENT_ROLE_ID,
  VIP_ROLE_ID,
  TEACHER_ROLE_ID,
  MOD_ROLE_ID,
];

// ----- ENV VALIDATION --------------------------------------------------------
// Fail fast and loudly if any role ID is missing. Without this the bot will
// happily run forever doing nothing, which is exactly the symptom you've been
// seeing.
const required = {
  DISCORD_TOKEN: TOKEN,
  FREE_MEMBER_ROLE_ID,
  STUDENT_ROLE_ID,
  VIP_ROLE_ID,
  TEACHER_ROLE_ID,
  MOD_ROLE_ID,
};
const missing = Object.entries(required)
  .filter(([, v]) => !v)
  .map(([k]) => k);
if (missing.length > 0) {
  console.error(
    `❌ Missing required environment variables: ${missing.join(", ")}`
  );
  process.exit(1);
}
console.log("✅ Environment variables loaded.");

// ----- HEALTH / STATUS STATE -------------------------------------------------
let isReady = false;
let lastReadyAt = null;
let lastSweepAt = null;
let lastSweepFixedCount = 0;
let lastSweepError = null;

// ----- DISCORD CLIENT --------------------------------------------------------
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers, // PRIVILEGED -- must be enabled in the Dev Portal
  ],
});

async function cleanRoles(member, context = "event") {
  if (!member || member.user?.bot) return false;

  const hasFreeMember = member.roles.cache.has(FREE_MEMBER_ROLE_ID);
  const hasStudent   = member.roles.cache.has(STUDENT_ROLE_ID);
  const hasVIP       = member.roles.cache.has(VIP_ROLE_ID);

  const hasBlocking = BLOCKING_FREE_MEMBER_ROLE_IDS.some((id) =>
    member.roles.cache.has(id)
  );

  let changed = false;

  // Rule 1: If they have Student/VIP/Teacher/Mod, remove Free Member
  if (hasFreeMember && hasBlocking) {
    try {
      await member.roles.remove(
        FREE_MEMBER_ROLE_ID,
        `Has paid/staff role (${context})`
      );
      console.log(`[${context}] ✂ Removed Free Member from ${member.user.tag}`);
      changed = true;
    } catch (err) {
      console.error(
        `[${context}] ✗ Failed removing Free Member from ${member.user.tag}: ${
          err?.message || err
        }`
      );
    }
  }

  // Rule 2: If they have VIP, remove Student
  if (hasVIP && hasStudent) {
    try {
      await member.roles.remove(
        STUDENT_ROLE_ID,
        `Upgraded to VIP (${context})`
      );
      console.log(
        `[${context}] ✂ Removed Student from ${member.user.tag} (has VIP)`
      );
      changed = true;
    } catch (err) {
      console.error(
        `[${context}] ✗ Failed removing Student from ${member.user.tag}: ${
          err?.message || err
        }`
      );
    }
  }

  return changed;
}

// Full sweep: catches any members whose role-update event the bot missed
// (e.g. while it was offline, restarting, or if Discord dropped the event).
async function sweepAllGuilds(reason) {
  lastSweepError = null;
  let totalFixed = 0;
  for (const guild of client.guilds.cache.values()) {
    try {
      const members = await guild.members.fetch(); // forces a fresh fetch
      let fixed = 0;
      for (const member of members.values()) {
        if (member.user.bot) continue;
        if (await cleanRoles(member, `sweep:${reason}`)) fixed++;
      }
      totalFixed += fixed;
      console.log(
        `[sweep:${reason}] ${guild.name}: scanned ${members.size}, fixed ${fixed}`
      );
    } catch (err) {
      lastSweepError = err?.message || String(err);
      console.error(`[sweep:${reason}] failed for ${guild.name}:`, err);
    }
  }
  lastSweepAt = new Date().toISOString();
  lastSweepFixedCount = totalFixed;
}

// ----- HTTP HEALTHCHECK SERVER ----------------------------------------------
// Railway can poll this URL and restart the container if it ever stops
// responding. It also gives you a public "is the bot alive?" page.
const server = http.createServer((req, res) => {
  const body = {
    status: isReady ? "ok" : "starting",
    botTag: client.user?.tag || null,
    wsPing: client.ws?.ping ?? null,
    guilds: client.guilds?.cache?.size ?? 0,
    uptimeSeconds: Math.round(process.uptime()),
    lastReadyAt,
    lastSweepAt,
    lastSweepFixedCount,
    lastSweepError,
  };
  res.writeHead(isReady ? 200 : 503, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body, null, 2));
});
server.listen(PORT, () => {
  console.log(`✅ Health server listening on :${PORT}`);
});

// ----- EVENTS ----------------------------------------------------------------
client.once(Events.ClientReady, async () => {
  isReady = true;
  lastReadyAt = new Date().toISOString();
  console.log(
    `✅ Logged in as ${client.user.tag} (ping ${client.ws.ping}ms, ${client.guilds.cache.size} guild(s))`
  );
  await sweepAllGuilds("startup");
  setInterval(() => {
    sweepAllGuilds("interval").catch((err) =>
      console.error("Periodic sweep failed:", err)
    );
  }, SWEEP_INTERVAL_MS);
});

// Catch members who land with roles already attached -- happens when Whop
// grants the Student role in the same OAuth flow as the join. In that case
// no GuildMemberUpdate ever fires, only GuildMemberAdd.
client.on(Events.GuildMemberAdd, async (member) => {
  console.log(`👋 Joined: ${member.user.tag} in ${member.guild.name}`);
  await cleanRoles(member, "join");
});

client.on(Events.GuildMemberUpdate, async (oldMember, newMember) => {
  try {
    await cleanRoles(newMember, "update");
  } catch (error) {
    console.error("Error cleaning roles:", error);
  }
});

// Heartbeat -- prints once a minute so you can confirm in Railway's log tail
// that the process is alive AND the gateway socket isn't silently wedged.
setInterval(() => {
  if (isReady) {
    console.log(
      `❤️  Heartbeat: ping=${client.ws.ping}ms guilds=${client.guilds.cache.size} uptime=${Math.round(
        process.uptime()
      )}s`
    );
  }
}, 60 * 1000);

// ----- CONNECTION DIAGNOSTICS -----------------------------------------------
client.on(Events.Error, (err) => console.error("Client error:", err));
client.on(Events.Warn, (msg) => console.warn("Client warn:", msg));
client.on(Events.ShardDisconnect, (event, id) => {
  isReady = false;
  console.warn(
    `⚠️  Shard ${id} disconnected (code ${event?.code}): ${event?.reason}`
  );
});
client.on(Events.ShardReconnecting, (id) =>
  console.log(`🔄 Shard ${id} reconnecting...`)
);
client.on(Events.ShardResume, (id, replayed) => {
  isReady = true;
  console.log(
    `✅ Shard ${id} resumed (replayed ${replayed} events) -- running catch-up sweep`
  );
  // After a reconnect we may have missed events while the socket was dead.
  // Sweep immediately instead of waiting up to SWEEP_INTERVAL_MS.
  sweepAllGuilds("shard-resume").catch((err) =>
    console.error("Resume sweep failed:", err)
  );
});

process.on("unhandledRejection", (reason) => {
  console.error("Unhandled promise rejection:", reason);
});
process.on("uncaughtException", (err) => {
  console.error("Uncaught exception:", err);
  // Node's recommendation: exit on uncaught exceptions because process state
  // is undefined. Railway's restart policy will bring us back up clean.
  process.exit(1);
});

// Graceful shutdown so Railway's deploys don't leave a zombie connection.
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    console.log(`Received ${sig}, shutting down...`);
    client.destroy();
    server.close(() => process.exit(0));
    // Hard fallback in case something hangs.
    setTimeout(() => process.exit(0), 5000).unref();
  });
}

client.login(TOKEN).catch((err) => {
  console.error("Failed to login to Discord:", err);
  process.exit(1);
});