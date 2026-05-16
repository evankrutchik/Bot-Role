const { Client, GatewayIntentBits } = require("discord.js");

const TOKEN = process.env.DISCORD_TOKEN;

// Main roles
const FREE_MEMBER_ROLE_ID = process.env.FREE_MEMBER_ROLE_ID;
const STUDENT_ROLE_ID = process.env.STUDENT_ROLE_ID;
const VIP_ROLE_ID = process.env.VIP_ROLE_ID;
const TEACHER_ROLE_ID = process.env.TEACHER_ROLE_ID;
const MOD_ROLE_ID = process.env.MOD_ROLE_ID;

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

client.once("ready", () => {
  console.log(`✅ Bot is online as ${client.user.tag}`);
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
    await member.roles.remove(FREE_MEMBER_ROLE_ID);
    console.log(`Removed Free Member from ${member.user.tag}`);
  }

  // Rule 2: If they have VIP, remove Student
  if (hasVIP && hasStudent) {
    await member.roles.remove(STUDENT_ROLE_ID);
    console.log(`Removed Student from ${member.user.tag} because they have VIP`);
  }
}

client.on("guildMemberUpdate", async (oldMember, newMember) => {
  try {
    await cleanRoles(newMember);
  } catch (error) {
    console.error("Error cleaning roles:", error);
  }
});

client.login(TOKEN);