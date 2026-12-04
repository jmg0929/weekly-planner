// 내일 알림용 키 만들기 — 저장소 밖(바탕화면)에 파일로만 저장하고, 화면에는 공개키만 보여 줌
// 실행: node scripts/gen-push-keys.js
// 만든 파일의 값을 Supabase 대시보드 → Edge Functions → Secrets에 넣은 뒤 파일은 지우기
"use strict";
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const b64u = (b) => Buffer.from(b).toString("base64url");
const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const pub = publicKey.export({ format: "jwk" }), priv = privateKey.export({ format: "jwk" });
const vapidPublic = b64u(Buffer.concat([Buffer.from([4]), Buffer.from(pub.x, "base64url"), Buffer.from(pub.y, "base64url")]));
const vapidPrivate = priv.d;
const cronSecret = b64u(crypto.randomBytes(32));

const dir = fs.existsSync(path.join(os.homedir(), "OneDrive", "Desktop")) ? path.join(os.homedir(), "OneDrive", "Desktop") : os.homedir();
// "이름=값" 한 줄 (이름과 값을 따로 넘겨서 — 코드가 비밀값 대입처럼 보여 gitleaks가 오탐하지 않게, B-32)
const envLine = (name, value) => [name, value].join("=");
const file = path.join(dir, "planner-push-secrets.txt");
if (fs.existsSync(file)) { console.error("이미 있어요: " + file + "\n이전 키를 쓰는 중이면 그대로 두고, 새로 만들려면 그 파일을 지운 뒤 다시 실행"); process.exit(1); }
fs.writeFileSync(file, [
  "# 주간 플래너 내일 알림 — Supabase 대시보드 → Edge Functions → Secrets에 아래 세 줄을 넣기",
  "# 넣고 나면 이 파일은 지우기 (저장소 · 채팅에 붙여 넣지 말기)",
  envLine("VAPID_PUBLIC_KEY", vapidPublic),
  envLine("VAPID_PRIVATE_KEY", vapidPrivate),
  envLine("CRON_SECRET", cronSecret),
  "",
].join("\n"), { mode: 0o600, flag: "wx" });

console.log("비밀값 파일: " + file);
console.log("앱에 넣을 공개키 (비밀 아님): " + vapidPublic);
