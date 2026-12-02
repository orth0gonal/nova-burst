import type { WalletAccount } from "@/payment/types";
import { HUMAN_WALLETS } from "@/payment/wallet-store";

/**
 * Local 2-player (two wallets on one computer) is hidden: it does not fit a
 * game where every player brings their own wallet. Online multiplayer, with
 * one browser session per player, is on the roadmap instead.
 */
export const ENABLE_LOCAL_2P = false;

/** Human seats the UI offers (wallet connection, balances, faucet chips). */
export const VISIBLE_HUMAN_WALLETS: readonly WalletAccount[] = ENABLE_LOCAL_2P
  ? HUMAN_WALLETS
  : HUMAN_WALLETS.slice(0, 1);
