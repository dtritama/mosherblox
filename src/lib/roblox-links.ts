/** The website's "trade with this user" page (Limited items). */
export const robloxTradeLink = (userId: number) => `https://www.roblox.com/users/${userId}/trade`;

/**
 * Link that opens the Roblox app on "Send Robux" to a user (sending only works in the app, not on
 * roblox.com). Same path the website uses when its Send button hands over to the app. The amount
 * is passed too; if the app doesn't fill it in, the admin types it (the order page shows it).
 * Only works on a device with the Roblox app installed.
 */
export function robloxSendLink(userId: number, amount: number) {
  const params = new URLSearchParams({
    direction: "send",
    userid: String(userId),
    amount: String(amount),
    transferorigination: "buyRobux",
  });
  return `roblox://navigation/currency_transfer?${params}`;
}
