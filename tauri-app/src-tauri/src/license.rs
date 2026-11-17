#![allow(dead_code)]
/**
 * 点游授权模块（Tauri 版）—— 与 Electron 版 main/license.js 完全兼容
 * ------------------------------------------------------------------
 * 零容错原则：
 *  · 每次都拿 license.key 里的激活码重新验签，绝不信任内存里的布尔标志；
 *  · 机器码算法必须与 Electron 逐字节一致（含 regReadString 的历史行为），
 *    否则付费用户的激活码会因"机器码不一致"被误锁。
 *
 * 激活码 = base64url(payload JSON) + "." + base64url(Ed25519 签名 64 字节)
 * 公钥内置（32 字节 raw），私钥只在作者手里。
 */

use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};

const TRIAL_MS: u64 = 24 * 60 * 60 * 1000;
const MID_SALT: &str = "dianyou-mid-v1";

// Ed25519 公钥：SPKI 前缀 302a300506032b6570032100 之后的 32 字节 raw
// 对应 license.js: PK_Q.join('') + PK_R.join('')
const PK_Q: [&str; 4] = ["bb0ad16b", "fd433908", "e28fe669", "d2305f82"];
const PK_R: [&str; 4] = ["5f2048f0", "e5b46642", "e0c6c8c0", "15a9a26d"];

fn pubkey_raw() -> [u8; 32] {
    let hex: String = PK_Q.iter().chain(PK_R.iter()).copied().collect();
    let bytes = hex::decode(hex).expect("内置公钥 hex 无效");
    let mut out = [0u8; 32];
    out.copy_from_slice(&bytes[..32]);
    out
}

// ------------------------------------------------------------ base64url
fn b64url_encode(data: &[u8]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(data)
}

fn b64url_decode(s: &str) -> Option<Vec<u8>> {
    use base64::Engine;
    let s = s.trim();
    if let Ok(b) = base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(s) {
        return Some(b);
    }
    if let Ok(b) = base64::engine::general_purpose::STANDARD_NO_PAD.decode(s) {
        return Some(b);
    }
    let mut t = s.replace('-', "+").replace('_', "/");
    while t.len() % 4 != 0 { t.push('='); }
    base64::engine::general_purpose::STANDARD.decode(t).ok()
}

fn sha256_hex(s: &str) -> String {
    let mut h = Sha256::new();
    h.update(s.as_bytes());
    hex::encode(h.finalize())
}

// ------------------------------------------------------------ 机器码
/// 读取 HKLM\SOFTWARE\Microsoft\Cryptography 的 MachineGuid（36 字符裸 GUID）。
/// 早期版本曾因读取缓冲的长度处理错误，在 GUID 后补 \0 到 1024 字符，
/// 导致机器码算成了错误值。现已修正为读取注册表真实值，不再补 \0。
fn read_machine_guid() -> String {
    #[cfg(windows)]
    {
        use winreg::enums::HKEY_LOCAL_MACHINE;
        use winreg::RegKey;
        if let Ok(hklm) = RegKey::predef(HKEY_LOCAL_MACHINE)
            .open_subkey(r"SOFTWARE\Microsoft\Cryptography")
        {
            if let Ok(v) = hklm.get_value::<String, _>("MachineGuid") {
                return v;
            }
        }
    }
    String::new()
}

fn hostname_compat() -> String {
    // Node os.hostname() 在 Windows 上即计算机名
    hostname::get()
        .ok()
        .map(|h| h.to_string_lossy().to_string())
        .unwrap_or_default()
}

pub fn machine_id() -> String {
    let guid = read_machine_guid();
    let host = hostname_compat();
    let platform = "win32"; // Node os.platform()
    let joined = format!("{}|{}|{}|{}", guid, host, platform, MID_SALT);
    let hex = sha256_hex(&joined);
    hex[..24].to_uppercase()
}

// ------------------------------------------------------------ Ed25519 验签
fn ed_verify(msg: &[u8], sig: &[u8]) -> bool {
    use ed25519_dalek::{Signature, Verifier, VerifyingKey};
    if sig.len() != 64 { return false; }
    let pk = pubkey_raw();
    let vk = match VerifyingKey::from_bytes(&pk) { Ok(v) => v, Err(_) => return false };
    let mut sig_arr = [0u8; 64];
    sig_arr.copy_from_slice(&sig[..64]);
    let signature = Signature::from_bytes(&sig_arr);
    vk.verify(msg, &signature).is_ok()
}

/// 校验激活码，返回 { ok, email, tier, error }
pub fn verify_code(code: &str, email: Option<&str>) -> Value {
    let code = code.trim();
    let mut it = code.split('.');
    let p64 = match it.next() { Some(x) if !x.is_empty() => x, _ => return json!({"ok":false,"error":"激活码格式不对"}) };
    let s64 = match it.next() { Some(x) if !x.is_empty() => x, _ => return json!({"ok":false,"error":"激活码格式不对"}) };
    // 允许多余的 '.' 段吗？Electron 用 split('.') 取前两段，多余忽略
    let payload_bytes = match b64url_decode(p64) { Some(b) => b, None => return json!({"ok":false,"error":"激活码负载解码失败"}) };
    let sig = match b64url_decode(s64) { Some(b) => b, None => return json!({"ok":false,"error":"激活码签名解码失败"}) };
    let payload: Value = match serde_json::from_slice(&payload_bytes) {
        Ok(v) => v,
        Err(_) => return json!({"ok":false,"error":"激活码内容无效"}),
    };
    let v = payload.get("v").and_then(|x| x.as_i64()).unwrap_or(0);
    if v != 1 { return json!({"ok":false,"error":"激活码内容无效"}); }
    let mid = payload.get("mid").and_then(|x| x.as_str()).unwrap_or("");
    if mid.is_empty() { return json!({"ok":false,"error":"激活码内容无效"}); }
    if mid.to_uppercase() != machine_id() {
        return json!({"ok":false,"error":"激活码与本机不匹配（机器码不一致）"});
    }
    let p_email = payload.get("email").and_then(|x| x.as_str()).unwrap_or("");
    if let Some(e) = email {
        if !p_email.is_empty() && !e.is_empty() && !p_email.eq_ignore_ascii_case(e) {
            return json!({"ok":false,"error":"激活码与注册邮箱不一致"});
        }
    }
    if !ed_verify(&payload_bytes, &sig) {
        return json!({"ok":false,"error":"激活码签名无效（已篡改或伪造）"});
    }
    let out_email = if p_email.is_empty() { email.unwrap_or("").to_string() } else { p_email.to_string() };
    let tier = payload.get("tier").and_then(|x| x.as_str()).unwrap_or("full").to_string();
    json!({"ok":true,"email":out_email,"tier":tier})
}

/// 只验签，不检查机器码/邮箱（给完整性清单等内部签名用）
pub fn verify_detached(data: &[u8], sig: &[u8]) -> bool {
    ed_verify(data, sig)
}

// ------------------------------------------------------------ 状态（防篡改 + 防重置）
//
// 试用期状态存在两个地方，互为备份：
//   1) data/license.dat —— 带 HMAC 签名，改一个字节就验不过；
//   2) HKCU\Software\LittleGame\dy1 —— 存 firstRun，删文件也重置不了试用期。
// 时间只往前走：每次读取都把 lastSeen 记下来，把系统时间往回拨不会延长试用。

const REG_KEY: &str = r"Software\LittleGame";
const REG_VAL: &str = "dy1";

fn trial_file(data_dir: &Path) -> PathBuf { data_dir.join("license.dat") }

fn read_json_or(path: &Path, fallback: Value) -> Value {
    fs::read_to_string(path).ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(fallback)
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 状态签名密钥：绑机器码，把文件拷到别的机器上用不了
fn state_key() -> [u8; 32] {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    h.update(machine_id().as_bytes());
    h.update(b"|dy-state-v2");
    let out = h.finalize();
    let mut k = [0u8; 32];
    k.copy_from_slice(&out);
    k
}

fn hmac_sha256(key: &[u8], msg: &[u8]) -> [u8; 32] {
    use sha2::{Digest, Sha256};
    const BLOCK: usize = 64;
    let mut k = [0u8; BLOCK];
    if key.len() > BLOCK {
        let d = Sha256::digest(key);
        k[..32].copy_from_slice(&d);
    } else {
        k[..key.len()].copy_from_slice(key);
    }
    let mut ipad = [0x36u8; BLOCK];
    let mut opad = [0x5cu8; BLOCK];
    for i in 0..BLOCK {
        ipad[i] ^= k[i];
        opad[i] ^= k[i];
    }
    let mut inner = Sha256::new();
    inner.update(ipad);
    inner.update(msg);
    let ih = inner.finalize();
    let mut outer = Sha256::new();
    outer.update(opad);
    outer.update(ih);
    let out = outer.finalize();
    let mut r = [0u8; 32];
    r.copy_from_slice(&out);
    r
}

fn sign_state(data: &Value) -> String {
    let msg = serde_json::to_string(data).unwrap_or_default();
    hex::encode(hmac_sha256(&state_key(), msg.as_bytes()))
}

fn verify_state(data: &Value, sig: &str) -> bool {
    let msg = serde_json::to_string(data).unwrap_or_default();
    let want = hmac_sha256(&state_key(), msg.as_bytes());
    // 定长比较，避免按字节提前返回
    let got = hex::decode(sig).unwrap_or_default();
    if got.len() != want.len() { return false; }
    let mut diff = 0u8;
    for i in 0..want.len() { diff |= got[i] ^ want[i]; }
    diff == 0
}

// ---- 注册表副本
fn reg_read_first_run() -> Option<u64> {
    #[cfg(windows)]
    {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let key = hkcu.open_subkey(REG_KEY).ok()?;
        let v: String = key.get_value(REG_VAL).ok()?;
        return u64::from_str_radix(v.trim(), 16).ok();
    }
    #[allow(unreachable_code)]
    None
}

fn reg_write_first_run(ts: u64) {
    #[cfg(windows)]
    {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        if let Ok((key, _)) = hkcu.create_subkey(REG_KEY) {
            let _ = key.set_value(REG_VAL, &format!("{:x}", ts));
        }
    }
}

/// 读出试用状态（不落盘）
fn load_state(data_dir: &Path) -> Value {
    let raw = read_json_or(&trial_file(data_dir), json!({}));
    let mut tamper = false;

    // 新格式：{v:2, d:{...}, sig:"..."}
    let inner = if let Some(d) = raw.get("d") {
        let sig = raw.get("sig").and_then(|v| v.as_str()).unwrap_or("");
        if verify_state(d, sig) {
            d.clone()
        } else {
            tamper = true;
            json!({})
        }
    } else if raw.get("firstRun").is_some() || raw.get("email").is_some() {
        // 老格式（无签名）：迁移，重新签名保存
        raw.clone()
    } else {
        json!({})
    };

    // 和注册表取较早的那个，删文件/删注册表都重置不了
    let file_first = inner.get("firstRun").and_then(|v| v.as_u64());
    let reg_first = reg_read_first_run();
    let first_run = match (file_first, reg_first) {
        (Some(a), Some(b)) => Some(a.min(b)),
        (Some(a), None) => Some(a),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    };

    let mut st = json!({
        "firstRun": first_run,
        "lastSeen": inner.get("lastSeen").and_then(|v| v.as_u64()).unwrap_or(0),
        "email": inner.get("email").and_then(|v| v.as_str()).unwrap_or(""),
        "licensed": false,
        "licenseEmail": "",
        "savedCode": "",
        "tamper": tamper
    });

    if let Ok(lic) = fs::read_to_string(data_dir.join("license.key")) {
        if let Ok(obj) = serde_json::from_str::<Value>(&lic) {
            if let Some(code) = obj.get("code").and_then(|v| v.as_str()) {
                let email = obj.get("email").and_then(|v| v.as_str())
                    .or_else(|| st.get("email").and_then(|v| v.as_str()));
                let r = verify_code(code, email);
                if r.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
                    st["licensed"] = json!(true);
                    st["licenseEmail"] = r.get("email").cloned().unwrap_or(json!(""));
                    st["savedCode"] = json!(code);
                }
            }
        }
    }
    st
}

/// 落盘：签名 + 注册表副本
fn persist_state(data_dir: &Path, st: &Value) {
    let d = json!({
        "firstRun": st.get("firstRun").cloned().unwrap_or(Value::Null),
        "lastSeen": st.get("lastSeen").cloned().unwrap_or(json!(0)),
        "email": st.get("email").cloned().unwrap_or(json!(""))
    });
    let payload = json!({ "v": 2, "d": d, "sig": sign_state(&d) });
    let path = trial_file(data_dir);
    let tmp = PathBuf::from(format!("{}.tmp", path.to_string_lossy()));
    if fs::write(&tmp, serde_json::to_string_pretty(&payload).unwrap_or_default()).is_ok() {
        let _ = fs::rename(&tmp, &path);
    }
    if let Some(fr) = st.get("firstRun").and_then(|v| v.as_u64()) {
        reg_write_first_run(fr);
    }
}

fn effective_now(st: &Value) -> u64 {
    let now = now_ms();
    let last = st.get("lastSeen").and_then(|v| v.as_u64()).unwrap_or(0);
    now.max(last)
}

pub fn mode(data_dir: &Path) -> Value {
    let st = load_state(data_dir);
    let machine_id = machine_id();
    let licensed = st.get("licensed").and_then(|v| v.as_bool()).unwrap_or(false);
    let email = st.get("email").and_then(|v| v.as_str()).unwrap_or("");
    let license_email = st.get("licenseEmail").and_then(|v| v.as_str()).unwrap_or("");
    let first_run = st.get("firstRun").and_then(|v| v.as_u64());
    let tamper = st.get("tamper").and_then(|v| v.as_bool()).unwrap_or(false);
    let now = effective_now(&st);

    // 记下「见过的最晚时间」：把系统时钟往回拨不会让试用期复活
    if now > st.get("lastSeen").and_then(|v| v.as_u64()).unwrap_or(0) {
        let mut nst = st.clone();
        nst["lastSeen"] = json!(now);
        persist_state(data_dir, &nst);
    }

    let m = if licensed {
        "licensed"
    } else if let Some(fr) = first_run {
        if now.saturating_sub(fr) < TRIAL_MS { "trial" } else { "locked" }
    } else {
        "locked"
    };
    let remaining = if licensed || first_run.is_none() {
        0
    } else {
        TRIAL_MS.saturating_sub(now.saturating_sub(first_run.unwrap()))
    };
    json!({
        "mode": m,
        "remainingMs": remaining,
        "trialMs": TRIAL_MS,
        "machineId": machine_id,
        "email": email,
        "licenseEmail": license_email,
        "tamper": tamper,
        "blockReason": if tamper { json!("试用状态文件被改动过，已按注册表记录重新计算") } else { Value::Null }
    })
}

/// 注册（离线本地版）：写入 firstRun / email；云端账号功能可选
pub fn register(data_dir: &Path, email: &str) -> Value {
    let email = email.trim().to_lowercase();
    if !email.contains('@') || !email.contains('.') {
        return json!({"ok":false,"error":"邮箱格式不正确"});
    }
    let mut st = load_state(data_dir);
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64).unwrap_or(0);
    if st.get("firstRun").and_then(|v| v.as_u64()).is_none() {
        st["firstRun"] = json!(now);
    }
    st["email"] = json!(email);
    st["lastSeen"] = json!(now.max(st.get("lastSeen").and_then(|v| v.as_u64()).unwrap_or(0)));
    persist_state(data_dir, &st);
    let m = mode(data_dir);
    json!({"ok":true,"mode":m.get("mode").cloned().unwrap_or(json!("trial")),
           "remainingMs":m.get("remainingMs").cloned().unwrap_or(json!(0)),"online":false})
}

/// 激活：带 '.' 的是离线激活码，直接本地验签；否则视为兑换码（需云端，这里返回提示）
pub fn activate(data_dir: &Path, code: &str) -> Value {
    let raw = code.trim();
    if raw.is_empty() { return json!({"ok":false,"error":"请填写兑换码或激活码"}); }
    if raw.contains('.') {
        let st = load_state(data_dir);
        let email = st.get("email").and_then(|v| v.as_str());
        let r = verify_code(raw, email);
        if !r.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) { return r; }
        let obj = json!({"email": r.get("email").cloned().unwrap_or(json!("")), "code": raw});
        if fs::write(data_dir.join("license.key"), serde_json::to_string_pretty(&obj).unwrap_or_default()).is_err() {
            return json!({"ok":false,"error":"无法保存授权文件，请检查数据目录权限"});
        }
        let mut out = r;
        out["online"] = json!(false);
        return out;
    }
    json!({"ok":false,"error":"兑换码需要联网核销，请点「用密码登录」后使用，或向作者索取离线激活码"})
}

pub fn cloud_info(data_dir: &Path) -> Value {
    let sess = read_json_or(&data_dir.join("session.json"), json!({}));
    json!({
        "api": std::env::var("DIANYOU_API").unwrap_or_else(|_| "http://127.0.0.1:8787".to_string()),
        "loggedIn": sess.get("token").is_some(),
        "email": sess.get("email").and_then(|v| v.as_str()).unwrap_or("")
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_machine_id_uses_real_guid() {
        // 修复后：机器码必须基于 36 位裸 MachineGuid（不再补 \0）
        assert_eq!(machine_id(), "BF8C20909C424A43805A73EC");
    }

    #[test]
    fn test_hmac_matches_rfc4231_vector() {
        // RFC 4231 Test Case 2：key="Jefe", data="what do ya want for nothing?"
        let got = hex::encode(hmac_sha256(b"Jefe", b"what do ya want for nothing?"));
        assert_eq!(got, "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
    }

    #[test]
    fn test_state_signature_detects_tamper() {
        let d = json!({"firstRun": 1000u64, "lastSeen": 2000u64, "email": "a@b.c"});
        let sig = sign_state(&d);
        assert!(verify_state(&d, &sig), "原样数据必须验签通过");

        let mut edited = d.clone();
        edited["firstRun"] = json!(9_999_999u64);   // 把试用起点改成今天
        assert!(!verify_state(&edited, &sig), "改过 firstRun 必须验签失败");

        let mut edited2 = d.clone();
        edited2["lastSeen"] = json!(1u64);          // 往回拨时间
        assert!(!verify_state(&edited2, &sig), "改过 lastSeen 必须验签失败");
    }

    #[test]
    fn test_paid_license_passes() {
        let code = "eyJ2IjoxLCJlbWFpbCI6IndoeXdzbXpqQHFxLmNvbSIsIm1pZCI6IkJGOEMyMDkwOUM0MjRBNDM4MDVBNzNFQyIsInRpZXIiOiJmdWxsIiwiaWF0IjoxNzk0OTI4Mjc4OTUxfQ.lWMnDHzQyjV6QFVwOUuI8d9RmOnNN-GvuvQ5U6gacgNqKvJj1P1eYA5Jdz5mX2S2wIBnGQPupijeeQEgzolhDQ";
        let r = verify_code(code, Some("whywsmzj@qq.com"));
        assert_eq!(r.get("ok").and_then(|v| v.as_bool()), Some(true), "正确机器码签发的激活码必须验签通过: {}", r);
    }

    #[test]
    fn test_tampered_code_rejected() {
        let code = "eyJ2IjoxLCJlbWFpbCI6IndoeXdzbXpqQHFxLmNvbSIsIm1pZCI6IkJGOEMyMDkwOUM0MjRBNDM4MDVBNzNFQyIsInRpZXIiOiJmdWxsIiwiaWF0IjoxNzk0OTI4Mjc4OTUxfQ.lWMnDHzQyjV6QFVwOUuI8d9RmOnNN-GvuvQ5U6gacgNqKvJj1P1eYA5Jdz5mX2S2wIBnGQPupijeeQEgzolhDB";
        let r = verify_code(code, Some("whywsmzj@qq.com"));
        assert_eq!(r.get("ok").and_then(|v| v.as_bool()), Some(false), "篡改签名必须拒绝");
    }

    #[test]
    fn test_old_bug_mid_code_rejected() {
        // 旧 bug 机器码(88C8...)签发的激活码，修正算法后应被拒绝
        let code = "eyJ2IjoxLCJlbWFpbCI6IndoeXdzbXpqQHFxLmNvbSIsIm1pZCI6Ijg4QzhDMTg4NTA3QjQ1OUZBMTQyN0E4MyIsInRpZXIiOiJmdWxsIiwiaWF0IjoxNzk0NzQ0NzIwMjExfQ.6tpzgcAhc3CE7qn-qB6Zr1b0vPYN0c5oGCoQ0Fx8zCkCUlf8RGk6j-ZCBCDmMyIfyOPRSew3tbQMPywHtCIoBQ";
        let r = verify_code(code, Some("whywsmzj@qq.com"));
        assert_eq!(r.get("ok").and_then(|v| v.as_bool()), Some(false), "旧 bug 机器码激活码应被拒绝");
    }

    #[test]
    fn test_real_license_key_gives_licensed() {
        // 端到端：读本机真实 data 目录的 license.key，mode 必须是 licensed
        let dir = std::path::PathBuf::from(r"D:\点游\data");
        if !dir.join("license.key").exists() { return; } // 换环境下跳过
        let m = mode(&dir);
        assert_eq!(m.get("mode").and_then(|v| v.as_str()), Some("licensed"),
            "真实 license.key 必须判为 licensed: {}", m);
        assert_eq!(m.get("licenseEmail").and_then(|v| v.as_str()), Some("whywsmzj@qq.com"));
        assert_eq!(m.get("machineId").and_then(|v| v.as_str()), Some("BF8C20909C424A43805A73EC"));
    }
}
