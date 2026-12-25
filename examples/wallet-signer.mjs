// A signer that never sees a private key. It serves one page on 127.0.0.1 and
// asks the browser wallet to sign there.
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";

const page = (path) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Sign one payment</title>
<style>body{font:16px/1.6 "Segoe UI",system-ui,sans-serif;background:#F3F0EA;color:#1F1E1D;max-width:560px;margin:64px auto;padding:0 24px}
h1{font-size:25px;font-weight:600}dl{display:grid;grid-template-columns:88px 1fr;gap:8px;border-block:1px solid #D8D4CC;padding:16px 0}dl[hidden]{display:none}
dt{color:#6B665E}dd{margin:0;font-family:"Cascadia Mono",monospace;font-size:14px;overflow-wrap:anywhere}
button{font:inherit;font-weight:600;border:0;border-radius:6px;padding:12px 24px;background:#B5562F;color:#fff;cursor:pointer}button:disabled{opacity:.5}</style>
<h1 id="t">Connect the wallet that will pay</h1><dl id="d" hidden></dl><button id="b">Connect wallet</button><p id="s" role="status"></p>
<script type="module">
const $=(i)=>document.getElementById(i), api=(p,b)=>fetch("${path}"+p,b&&{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(b)}).then(r=>r.json());
const say=(m)=>$("s").textContent=m;
let from;
$("b").onclick=async()=>{ $("b").disabled=true; try{
  if(!window.ethereum) throw new Error("No browser wallet found.");
  if(!from){ [from]=await ethereum.request({method:"eth_requestAccounts"});
    try{await ethereum.request({method:"wallet_switchEthereumChain",params:[{chainId:"0x2105"}]})}catch(e){if(e.code===4001)throw e; throw new Error("Switch the wallet to Base, then try again.")}
    await api("/account",{address:from}); say("Reading the price..."); 
    let q; while(!(q=await api("/request")).typedData) await new Promise(r=>setTimeout(r,300));
    window.q=q; const m=q.typedData.message; $("t").textContent="Sign one payment of $"+(Number(m.value)/1e6).toFixed(2);
    $("d").innerHTML=""; for(const [k,v] of [["From",m.from],["To",m.to],["Network","Base"],["Token","USDC, no gas fee"],["Expires",new Date(m.validBefore*1000).toLocaleTimeString()]]){const a=document.createElement("dt"),b=document.createElement("dd");a.textContent=k;b.textContent=v;$("d").append(a,b)}
    $("d").hidden=false; $("b").textContent="Sign in wallet"; say("");
  } else {
    const signature=await ethereum.request({method:"eth_signTypedData_v4",params:[from,JSON.stringify(window.q.typedData)]});
    await api("/signature",{signature}); $("b").hidden=true; say("Signed. You can close this tab.");return }
 }catch(e){say(e.message||String(e))} $("b").disabled=false };
</script></html>`;

const DOMAIN = [
  { name: "name", type: "string" }, { name: "version", type: "string" },
  { name: "chainId", type: "uint256" }, { name: "verifyingContract", type: "address" },
];

export async function walletSigner({ timeoutMs = Number(process.env.WALLET_PAGE_MINUTES ?? 60) * 60_000 } = {}) {
  const path = `/${randomBytes(12).toString("hex")}`;
  let request, gotAccount, gotSignature;
  const account = new Promise((r) => (gotAccount = r));
  const signature = new Promise((r) => (gotSignature = r));

  const server = createServer(async (req, res) => {
    const host = `127.0.0.1:${server.address().port}`;
    const origin = req.headers.origin;
    if (req.headers.host !== host || (origin && origin !== `http://${host}`) || !req.url.startsWith(path)) {
      return res.writeHead(404).end();
    }
    const route = req.url.slice(path.length);
    if (req.method === "GET" && route === "") {
      return res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(page(path));
    }
    let body = "";
    for await (const c of req) if ((body += c).length > 10_000) return res.writeHead(413).end();
    let input = {};
    try { input = body ? JSON.parse(body) : {}; } catch { return res.writeHead(400).end("{}"); }
    if (route === "/account" && /^0x[0-9a-fA-F]{40}$/.test(input.address)) gotAccount(input.address);
    if (route === "/signature" && /^0x[0-9a-fA-F]+$/.test(input.signature)) gotSignature(input.signature);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(route === "/request" && request ? request : "{}");
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}${path}`;
  const close = () => { server.closeAllConnections(); server.close(); };
  console.log(`Open this page in the browser that holds your wallet:\n  ${url}\n`);

  let timer;
  const expired = new Promise((_, no) => (timer = setTimeout(() => no(new Error("nobody signed in time")), timeoutMs)));
  expired.catch(() => {});
  const address = await Promise.race([account, expired]);
  return {
    address,
    async signTypedData(m) {
      const json = (_, v) => (typeof v === "bigint" ? v.toString() : v);
      request = JSON.stringify({ typedData: { ...m, types: { EIP712Domain: DOMAIN, ...m.types } } }, json);
      const s = await Promise.race([signature, expired]);
      setTimeout(close, 1500).unref();
      return s;
    },
    close: () => { clearTimeout(timer); close(); },
  };
}
