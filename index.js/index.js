const { Client, GatewayIntentBits, Events } = require("discord.js");

const TOKEN = process.env.DISCORD_TOKEN;

// Main roles
const FREE_MEMBER_ROLE_ID = process.env.FREE_MEMBER_ROLE_ID;
const STUDENT_ROLE_ID = process.env.STUDENT_ROLE_ID;
const VIP_ROLE_ID = process.env.VIP_ROLE_ID;
const TEACHER_ROLE_ID = process.env.TEACHER_ROLE_ID;
const MOD_ROLE_ID = process.env.MOD_ROLE_ID;

// How often to run a full safety sweep across every member (ms).
const SWEEP_INTERVAL_MS = 10 * 60 * 1000; // 10 minutes

// Any role in this list will remove Free Member
const BLOCKING_FREE_MEMBER_ROLE_IDS = [
  STUDENT_ROLE_ID,
  VIP_ROLE_ID,
  TEACHER_ROLE_ID,
  MOD_ROLE_ID,
];

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
  ],
});

async function cleanRoles(member) {
  const hasFreeMember = member.roles.cache.has(FREE_MEMBER_ROLE_ID);
  const hasStudent = member.roles.cache.has(STUDENT_ROLE_ID);
  const hasVIP = member.roles.cache.has(VIP_ROLE_ID);

  const hasFreeMemberBlockingRole = BLOCKING_FREE_MEMBER_ROLE_IDS.some((roleId) =>
    member.roles.cache.has(roleId)
  );

  // Rule 1: If they have Student/VIP/Teacher/Mod, remove Free Member
  if (hasFreeMember && hasFreeMemberBlockingRole) {
    try {
      await member.roles.remove(FREE_MEMBER_ROLE_ID, "Has a paid/staff role");
      console.log(`Removed Free Member from ${member.user.tag}`);
    } catch (err) {
      console.error(`Failed to remove Free Member from ${member.user.tag}:`, err);
    }
  }

  // Rule 2: If they have VIP, remove Student
  if (hasVIP && hasStudent) {
    try {
      await member.roles.remove(STUDENT_ROLE_ID, "Upgraded to VIP");
      console.log(`Removed Student from ${member.user.tag} because they have VIP`);
    } catch (err) {
      console.error(`Failed to remove Student from ${member.user.tag}:`, err);
    }
  }
}

// Full sweep: catches any members whose role-update event the bot missed
// (e.g. while it was offline, restarting, or if Discord dropped the event).
async function sweepAllGuilds(reason) {
  for (const guild of client.guilds.cache.values()) {
    try {
      const members = await guild.members.fetch();
      let fixedCount = 0;
      for (const member of members.values()) {
        if (member.user.bot) continue;
        const before = member.roles.cache.size;
        await cleanRoles(member);
        if (member.roles.cache.size !== before) fixedCount++;
      }
      console.log(`[sweep:${reason}] ${guild.name}: scanned ${members.size}, fixed ${fixedCount}`);
    } catch (err) {
      console.error(`[sweep:${reason}] Failed for guild ${guild.name}:`, err);
    }
  }
}

client.once(Events.ClientReady, async () => {
  console.log(`✅ Bot is online as ${client.user.tag}`);
  // Catch anything that happened while the bot was offline.
  await sweepAllGuilds("startup");
  // Then run a periodic safety net in case any live events are dropped.
  setInterval(() => {
    sweepAllGuilds("interval").catch((err) =>
      console.error("Periodic sweep failed:", err)
    );
  }, SWEEP_INTERVAL_MS);
});

client.on(Events.GuildMemberUpdate, async (oldMember, newMember) => {
  try {
    await cleanRoles(newMember);
  } catch (error) {
    console.error("Error cleaning roles:", error);
  }
});

// Visibility into connection problems (a common cause of "sometimes inactive").
client.on(Events.Error, (err) => console.error("Client error:", err));
client.on(Events.Warn, (msg) => console.warn("Client warn:", msg));
client.on(Events.ShardDisconnect, (event, id) =>
  console.warn(`Shard ${id} disconnected:`, event?.code, event?.reason)
);
client.on(Events.ShardReconnecting, (id) =>
  console.log(`Shard ${id} reconnecting...`)
);
client.on(Events.ShardResume, (id, replayed) =>
  console.log(`Shard ${id} resumed (replayed ${replayed} events)`)
);

process.on("unhandledRejection", (reason) => {
  console.error("Unhandled promise rejection:", reason);
});
process.on("uncaughtException", (err) => {
  console.error("Uncaught exception:", err);
});

client.login(TOKEN);