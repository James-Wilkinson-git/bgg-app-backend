import dotenv from "dotenv";

dotenv.config();

const applicationId = process.env.DISCORD_APPLICATION_ID;
const botToken = process.env.DISCORD_BOT_TOKEN;
if (!applicationId || !botToken) {
  console.error(
    "Missing DISCORD_APPLICATION_ID or DISCORD_BOT_TOKEN environment variable.",
  );
  process.exit(1);
}

const commandsUrl = `https://discord.com/api/v10/applications/${encodeURIComponent(applicationId)}/commands`;
const headers = {
  Authorization: `Bot ${botToken}`,
  "Content-Type": "application/json",
};
const existingResponse = await fetch(commandsUrl, { headers });
if (!existingResponse.ok) {
  const details = await existingResponse.text();
  console.error(
    `Could not list Discord application commands (HTTP ${existingResponse.status}): ${details}`,
  );
  process.exit(1);
}

const existingCommands = await existingResponse.json();
const existingCommand = existingCommands.find(
  (command) => command.name === "sync-collection",
);
const commandUrl = existingCommand
  ? `${commandsUrl}/${encodeURIComponent(existingCommand.id)}`
  : commandsUrl;
const response = await fetch(commandUrl, {
  method: existingCommand ? "PUT" : "POST",
  headers,
  body: JSON.stringify({
    name: "sync-collection",
    description: "Check my BoardGameGeek collection for changes",
  }),
});

if (!response.ok) {
  const details = await response.text();
  console.error(
    `Discord command registration failed with HTTP ${response.status}: ${details}`,
  );
  process.exit(1);
}

console.log("Registered the /sync-collection Discord command.");
