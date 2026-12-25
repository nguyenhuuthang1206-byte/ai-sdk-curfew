// A local x402 seller. It checks the EIP-712 signature and refuses reused
// nonces, as USDC on Base does.
import { createServer } from "node:http";
import { verifyTypedData } from "viem";

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64");
const TYPES = {
  TransferWithAuthorization: [
    { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
  ],
};
const ASSET = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const PAYEE = "0x617dA9383fbA67e86137BC4924b8b7E400fB7C9e";

export async function startSeller(body, tweak = {}) {
  const s = { quotes: 0, paidCalls: 0, settled: new Map(), body, ...tweak };
  const server = createServer(async (req, res) => {
    const url = `${s.origin}${req.url}`;
    const offer = {
      scheme: "exact", network: "eip155:8453", amount: "10000", asset: ASSET, payTo: PAYEE,
      maxTimeoutSeconds: 300, extra: { name: "USD Coin", version: "2" }, ...s.offer,
    };
    const terms = b64({ x402Version: 2, error: "Payment required", resource: { url: s.resourceUrl ?? url, description: "", mimeType: "application/json" }, accepts: [offer] });
    const header = req.headers["payment-signature"];
    if (!header) {
      s.quotes++;
      res.writeHead(s.quoteStatus ?? 402, { "PAYMENT-REQUIRED": terms });
      return res.end("{}");
    }
    s.paidCalls++;
    const { payload } = JSON.parse(Buffer.from(header, "base64").toString());
    const a = payload.authorization;
    const valid = await verifyTypedData({
      address: a.from, signature: payload.signature, primaryType: "TransferWithAuthorization", types: TYPES, message: a,
      domain: { name: "USD Coin", version: "2", chainId: 8453, verifyingContract: ASSET },
    });
    if (!valid || a.to.toLowerCase() !== offer.payTo.toLowerCase() || a.value !== offer.amount || s.reject) {
      res.writeHead(402, { "PAYMENT-REQUIRED": terms });
      return res.end("{}");
    }
    const tx = s.settled.get(a.nonce) ?? `0x${String(s.settled.size + 1).padStart(64, "0")}`;
    if (!s.neverSettle) s.settled.set(a.nonce, tx);
    if (s.dropReplies > 0) { s.dropReplies--; return req.socket.destroy(); }
    const receipt = s.neverSettle ? {} : { "PAYMENT-RESPONSE": b64({ success: true, transaction: tx, network: "eip155:8453", payer: a.from }) };
    res.writeHead(s.neverSettle ? 500 : (s.paidStatus ?? 200), receipt);
    res.end(s.rawBody ?? JSON.stringify(s.body));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  s.origin = `http://127.0.0.1:${server.address().port}`;
  s.close = () => { server.closeAllConnections(); server.close(); };
  return s;
}
