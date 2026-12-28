import { REST, Routes } from 'discord.js';
import 'dotenv/config';
import { commandBuilders } from '../bot/commands';

async function main(): Promise<void> {
  const token = process.env.DISCORD_TOKEN;
  const clientId = process.env.DISCORD_CLIENT_ID;
  if (!token || !clientId) throw new Error('Set DISCORD_TOKEN and DISCORD_CLIENT_ID in .env before deploying commands.');
  const rest = new REST({ version: '10' }).setToken(token);
  const body = commandBuilders.map((command) => command.toJSON());
  const guildId = process.env.COMMAND_GUILD_ID;
  const route = guildId ? Routes.applicationGuildCommands(clientId, guildId) : Routes.applicationCommands(clientId);
  await rest.put(route, { body });
  console.log(`Registered ${body.length} commands ${guildId ? `to guild ${guildId}` : 'globally'}.`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
