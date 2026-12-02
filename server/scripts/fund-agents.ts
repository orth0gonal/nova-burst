/**
 * Operator script: distribute test USDC held by the settlement agent to the
 * bot agents and the treasury, and print every agent's balances.
 *   npm run agents:fund            # show balances only
 *   npm run agents:fund -- 3       # top each bot up to 3 USDC, treasury to 1 USDC
 */
import { createWalletClient, formatEther, formatUnits, http, parseAbi } from "viem";
import { privateKeyToAccount } from "viem/accounts";

import { networkClients, usdcBalances } from "../chain";
import { loadConfig } from "../config";

const ERC20 = parseAbi(["function transfer(address to, uint256 value) returns (bool)"]);
const TREASURY_TARGET = 1_000_000n;

async function main(): Promise<void> {
  const config = loadConfig();
  const net = networkClients(config.paymentNetwork, config.rpc[config.paymentNetwork]);
  const settlement = privateKeyToAccount(config.keys.settlement);
  const treasury = privateKeyToAccount(config.keys.treasury);
  const bots = config.keys.bots.map(k => privateKeyToAccount(k));
  const targetArg = process.argv[2];
  const botTarget = targetArg ? BigInt(Math.round(Number(targetArg) * 1e6)) : undefined;

  const show = async (): Promise<Record<string, string>> => {
    const all = [settlement, treasury, ...bots].map(a => a.address);
    const balances = await usdcBalances(net, all);
    const gas = await net.publicClient.getBalance({ address: settlement.address });
    console.log(`network ${net.network} · settlement agent gas ${formatEther(gas)} ETH`);
    for (const [name, acct] of [["settlement", settlement], ["treasury", treasury], ...bots.map((b, i) => [`bot${i + 1}`, b] as const)] as const) {
      console.log(`  ${name.padEnd(10)} ${acct.address}  ${formatUnits(BigInt(balances[acct.address.toLowerCase()]), 6)} USDC`);
    }
    return balances;
  };

  const balances = await show();
  if (botTarget === undefined) {
    return;
  }
  const wallet = createWalletClient({ account: settlement, chain: net.chain, transport: http(config.rpc[net.network]) });
  const plan = [
    ...bots.map(b => ({ to: b.address, target: botTarget })),
    { to: treasury.address, target: TREASURY_TARGET },
  ];
  for (const { to, target } of plan) {
    const have = BigInt(balances[to.toLowerCase()]);
    if (have >= target) {
      continue;
    }
    const hash = await wallet.writeContract({
      address: net.usdc.address,
      abi: ERC20,
      functionName: "transfer",
      args: [to, target - have],
    });
    console.log(`  topped up ${to} by ${formatUnits(target - have, 6)} USDC: ${net.usdc.explorerTx}${hash}`);
    await net.publicClient.waitForTransactionReceipt({ hash });
  }
  await show();
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
