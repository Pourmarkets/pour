import { type Address, type Hex, getAddress, parseEther } from 'viem';
import { PourAlphaAgentClient } from '@pour/agent-sdk';

const vaultAddress = process.env.POUR_VAULT_ADDRESS;
const operatorPrivateKey = process.env.OPERATOR_PRIVATE_KEY;
const rpcUrl = process.env.ELYSIUM_RPC_URL;

if (!vaultAddress || !operatorPrivateKey || !rpcUrl) {
  console.error('Set POUR_VAULT_ADDRESS, OPERATOR_PRIVATE_KEY, and ELYSIUM_RPC_URL in env.');
  process.exit(1);
}

const client = new PourAlphaAgentClient({
  vaultAddress: getAddress(vaultAddress),
  operatorPrivateKey: operatorPrivateKey as Hex,
  rpcUrl,
  wsUrl: process.env.POUR_WS_URL,
});

const clipKntq = parseEther(process.env.BUY_CLIP_KNTQ ?? '25');
let busy = false;

const unsubscribe = client.subscribe(['trades', `vault:${client.vaultAddress}`], (event) => {
  if (busy || event.type !== 'trade') return;
  const data = event.data as { token?: string; isBuy?: boolean } | undefined;
  if (!data?.token || !data.isBuy) return;

  busy = true;
  const token = getAddress(data.token) as Address;
  void (async () => {
    try {
      const check = await client.canBuy(token, clipKntq);
      if (!check.ok) {
        console.log(`[skip] ${token}: ${check.reason}`);
        return;
      }
      const tx = await client.trade({
        token,
        isBuy: true,
        amountIn: clipKntq,
        minOut: 1n,
        deadlineSeconds: 120,
      });
      console.log(`[buy] token=${token} tx=${tx.hash}`);
      await tx.waitForReceipt();
    } catch (error) {
      console.error('[trade-error]', error instanceof Error ? error.message : String(error));
    } finally {
      busy = false;
    }
  })();
});

process.once('SIGINT', () => {
  unsubscribe();
  process.exit(0);
});
