function required(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `Missing ${name}. Copy e2e/.env.example to e2e/.env and fill it in.`
    );
  }
  return value;
}

export const env = {
  get adminEmail() {
    return required("E2E_ADMIN_EMAIL");
  },
  get adminPassword() {
    return required("E2E_ADMIN_PASSWORD");
  },
  whatsappConnection: process.env.E2E_WHATSAPP_CONNECTION ?? "WhatsApp",
  telegramConnection: process.env.E2E_TELEGRAM_CONNECTION ?? "Telegram",
  humanTimeoutMs: Number(process.env.E2E_HUMAN_TIMEOUT_MS ?? 180_000),
};
