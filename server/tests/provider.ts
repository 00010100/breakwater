import { createHash, createSign, generateKeyPairSync, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

const b64 = (data: string | Buffer): string => Buffer.from(data).toString("base64url");

/**
 * Свой OpenID-сервер вместо Telegram: те же адреса, код с PKCE, вход по номеру и
 * ключу, подписанный ответ. user — кого он сейчас «узнаёт».
 */
export class Provider {
  user: Record<string, unknown> = { sub: "tg-sub-1", id: 9001, name: "Оля" };
  /** Подменить что-то в ответе. */
  spoil: (claims: Record<string, unknown>) => Record<string, unknown> = (c) => c;
  issuer = "";
  readonly id = "123456";
  readonly secret = "test-login-secret";
  private server!: Server;
  private readonly codes = new Map<string, { challenge: string; nonce: string; redirect: string }>();
  private readonly keys = generateKeyPairSync("rsa", { modulusLength: 2048 });

  async start(): Promise<void> {
    this.server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        const answer = this.answer(new URL(request.url!, this.issuer).pathname, request.headers.authorization ?? "", new URLSearchParams(body));
        response.writeHead(answer ? 200 : 400, { "content-type": "application/json" }).end(JSON.stringify(answer ?? { error: "invalid_grant" }));
      });
    });
    await new Promise<void>((done) => this.server.listen(0, "127.0.0.1", done));
    this.issuer = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  stop = (): Promise<void> => new Promise((done) => this.server.close(() => done()));

  /** Игрок нажал «Дозволити» на странице входа: вот куда его вернут. */
  approve(address: string): string {
    const q = new URL(address).searchParams;
    if (q.get("client_id") !== this.id || q.get("response_type") !== "code" || q.get("code_challenge_method") !== "S256") throw new Error("Неверный запрос входа");
    const code = randomUUID();
    this.codes.set(code, { challenge: q.get("code_challenge")!, nonce: q.get("nonce")!, redirect: q.get("redirect_uri")! });
    return `${q.get("redirect_uri")}?code=${code}&state=${q.get("state")}&iss=${encodeURIComponent(this.issuer)}`;
  }

  private answer(path: string, auth: string, form: URLSearchParams): object | null {
    const { issuer } = this;
    if (path === "/.well-known/openid-configuration") {
      return {
        issuer, authorization_endpoint: `${issuer}/auth`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/keys`, response_types_supported: ["code"],
        subject_types_supported: ["public"], id_token_signing_alg_values_supported: ["RS256"], authorization_response_iss_parameter_supported: true,
      };
    }
    if (path === "/keys") return { keys: [{ ...this.keys.publicKey.export({ format: "jwk" }), kid: "k1", use: "sig", alg: "RS256" }] };
    if (path !== "/token") return null;
    const asked = this.codes.get(form.get("code") ?? "");
    this.codes.delete(form.get("code") ?? "");
    const proof = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
    if (!asked || asked.challenge !== proof || asked.redirect !== form.get("redirect_uri") || auth !== `Basic ${Buffer.from(`${this.id}:${this.secret}`).toString("base64")}`) return null;
    const now = Math.floor(Date.now() / 1000);
    const claims = this.spoil({ iss: issuer, aud: this.id, iat: now, exp: now + 300, nonce: asked.nonce, ...this.user });
    const text = `${b64(JSON.stringify({ alg: "RS256", kid: "k1", typ: "JWT" }))}.${b64(JSON.stringify(claims))}`;
    const signature = createSign("RSA-SHA256").update(text).sign(this.keys.privateKey);
    return { access_token: "unused", token_type: "Bearer", expires_in: 300, id_token: `${text}.${b64(signature)}` };
  }
}
