// Shared B01 fixtures (`include!`d by the B01 contract modules). Every
// encrypted blob below was produced on 16/11/2026 by the code that existed
// before the GPL rewrite (crypto::derive_key + crypto::seal with fixed salt
// and nonce, which is byte for byte what crypto::encrypt and the vault save
// write). The rewrite has to open them unchanged: they stand for the files
// users already have on disk. Do not regenerate them with new code.
// See docs/gpl-rewrite/specs/B01-accounts-crypto-login-backup.md, section 2.

/// Plain text of the fixture vaults: one account written by the current app
/// (every field, RFC 3339 human-check mark, password history) and one written
/// by the old C# app (nulls, legacy `BrowserTrackerId` spelling, short
/// fractional seconds). Kept on one line so a CRLF checkout cannot change it.
const B01_PLAIN_V4: &str = r#"[{"Valid":true,"SecurityToken":"B01-CONTRACT-COOKIE-ONE","Username":"contract_alt_one","LastUse":"2026-11-16T10:20:30.123456789","Alias":"Main","Description":"first","Password":"Pass-one-1","PasswordHistory":["old-one-b","old-one-a"],"Group":"Farm","UserID":1001,"Fields":{"Note":"x"},"LastAttemptedRefresh":"2026-11-15T08:00:00","BrowserTrackerID":"123456789","HumanCheckAt":"2026-11-16T10:00:00+00:00"},{"Valid":false,"SecurityToken":"","Username":"contract_alt_two","LastUse":"2020-01-02T03:04:05.6","Alias":null,"Description":null,"Password":null,"Group":null,"UserID":1002,"Fields":null,"LastAttemptedRefresh":null,"BrowserTrackerId":"42"}]"#;

/// Password of the password-vault fixture (`B01_VAULT_PASSWORD_HEX`).
const B01_VAULT_PASSWORD: &str = "Contract Pass 01";
/// Password of the export fixture (`B01_EXPORT_HEX`).
const B01_EXPORT_PASSWORD: &str = "Export Pass 99";
/// Password of the transition-header fixture (`B01_TRANSITION_HEX`).
const B01_TRANSITION_PASSWORD: &str = "transition-pw";
/// Identifier/user pair of the device-wrapper fixture (`B01_KEYFILE_DEVICE_BLOB_HEX`).
const B01_FIXTURE_DEVICE_SECRET: &str = "FIXTURE-PC|fixture-user|ram-device-v1";

/// The master key of the device-key fixtures: bytes 0, 1, ..., 31.
fn b01_fixture_master() -> Vec<u8> {
    (0u8..32).collect()
}

/// `derive_key(sha512("b01-contract"), [0x5a; 16])`.
const B01_DERIVED_KEY_HEX: &str = "d10bbf910f9b50268de0d7ef7d74debddedff630b2b49a97ab066d2f50368511";
/// `seal(b"b01 contract plaintext", nonce [0x24; 24], key [0x07; 32])`.
const B01_SEALED_HEX: &str = "6f39e7509cafe48ed6cc9aa82f7024c41fece686d282faea77eda81f314cd6a1ce227004d255";
/// AccountData.json protected by a user password (Pass Lock):
/// RAM_HEADER | salt [0x11; 16] | nonce [0x12; 24] | secretbox(B01_PLAIN_V4).
const B01_VAULT_PASSWORD_HEX: &str = concat!(
    "526f626c6f78204163636f756e74204d616e6167657220637265617465642062792069633377306c6632322040206769",
    "746875622e636f6d202e2e2e2e2e2e2e1111111111111111111111111111111112121212121212121212121212121212",
    "12121212121212121ee61fb91d63a08ab27c857f5e1861b865f4301259e12e1b16ffd64a72fb77d940a866958909930e",
    "e12701212d2f732345ffd7706962d95c54e043a304ed352eecf53200df35454afd04d5efa06a52d77bccc7f8a8fb02e1",
    "3bea3a5d762954ae595312fbf02d2abce6bfeff82a4d1ff62a22a3f77b55b3e9baa877bd7a8e1eb1fa8112f6db67a342",
    "fce3ae1396debc62b15fa177c523a4c7c766a454455999bdf503904edcbf7e6c6308986322952dd69741054d1b4be327",
    "878badcdc4b8a9df9a67471e5e01aa0be02b3c4d61bbb81f2b1fdce8b6f00654baa9fa98a03cb589f500ddc4f284b37c",
    "0e85c7541129b61858086a669c4e0f52976db57a023c1cf9d6aca58712f1286671cf4f88cfdb1a8d3f93d1af706fbf72",
    "ee01afaa8f4ea8d20ebd8bf5adeba9321d9687b94ca207185082b4be9b0972216bb455262dc2069c64371146345340b9",
    "f87d5b2a2b47bd5344dcfa30a7e850f92090c463cb0866a0eb5e7e9ce0381c0583458902ffe04be6421d5746ad659d99",
    "0b3faaef84278c49ea1b1b80b39639e27ea0587d6acf49f126bd28b6b69af71edb555d2fbabdaaf3d5545734734a3e43",
    "207b0dc4e76d7612e9dff322f64c05d17bf882ee2d050e9b47afc0647019600f804bf9ee7fcfe40f5c71939389eb8181",
    "96bf1efa8600150d57c6edb19177fd0797c1ecc9f4bd5073923019f8bba13cc03448e10c21107161ca3f295673ac595e",
    "1c26c7add43cdc3517fbab97ce50d21e80ab287c7ed610a3ce6526c183e556924979b14d635c03c24aecb3816088e38b",
    "6acb872c59293f394e7010903edcd68ffa36f3f16ba6e9d01cd9e69300ec4e7a27839eca5daf55237ede9404b1f69ea3",
    "ee2cf0c1f53623b06c70dab7204aa285e5075674aeab212960b70856e86307672ea6126bf4e37356be10a2d758",
);
/// AccountData.json protected by the device key whose master is
/// `b01_fixture_master()`: salt [0x22; 16], nonce [0x23; 24].
const B01_VAULT_DEVICE_HEX: &str = concat!(
    "526f626c6f78204163636f756e74204d616e6167657220637265617465642062792069633377306c6632322040206769",
    "746875622e636f6d202e2e2e2e2e2e2e2222222222222222222222222222222223232323232323232323232323232323",
    "23232323232323239651dacdd81aea05c891b9cf9a1f68378a54637b7c2d0ce80dc8eb1039c1cac051489fc4f0736849",
    "f89c26ae9036cd5e096b2db8ef33266a11bcfa8b16e51fbf5499d8f1d777772351b6c58e4d899056f20041e9e6b401b2",
    "cc269fb7eee9b5f6edd9009d1135af4d368c86db1e4148bf596c59b14192d7e22f06fe6e84830c029ecefd3298dda2de",
    "a43373bbd528038a85fefe855bf3f453f4973a3affd333e8bc11ec0fe28b60d3f191fde0acf1c16f6c2b666308bc184a",
    "1203cc2558fa156696999815ddf5e8e2a83eddd541ae952f41416021713619e5dc9a6e100037ce92c25402e14cefdbad",
    "d6bba179a7690f34402fb74ea10cfd9a1a89b1eefc78337bd455b1e5482ab8d8bb6c04372316fdee6634db5700c52ae7",
    "0ee1d715a7e01212d86363d03fa70c465e90e3f3acd15b0f149cd237dfdc5cec17c93668779f11ddcfb0489b94ea6ca2",
    "974d4c493b9d5bf3d7893855ff0b18baf25ba253438539dd9e582f08bf7e87a44192e0a552ae857cb16294636d633d80",
    "15d5ea98d3cd3dfc44dace4414c3f29e7c23a1e8c2f363ad8c47925f0a8e9b9f5b7b7c8370846f048bc4c4e70152013a",
    "ea2e7427b5e68e3571bab98952423b4b2abf83ae5319a630fca02d0ba43fbd7c6bf490788e41c33fdf8abf896322a849",
    "549936d8d5676e1ace83d7364797abc29ca9f1c58ed4f642924e67120288bcd89f2d10df5d081bd4bb95ba5aaa348c9a",
    "a733190e7e0a18da4d0cc224f172b599ae408ad735367c9473afd525a6f6a3dc0bf21a774d9c3c6c8fd0ed95ee71da6b",
    "ef930892ffba3dc1a90b56cfbf748d4d4fdd04b33d86331ec8e39b07f42c2f8eaa4d78ebe8f9de97134a3889d04e8a65",
    "a64b3b8a83e56c631b116e7660acc3552f6809026068ed1851f558e9d7357a5b27a09f169d8d46f3fcc89f3476",
);
/// A file with the older "transition" header, password `B01_TRANSITION_PASSWORD`, content `[]`.
const B01_TRANSITION_HEX: &str = concat!(
    "526f626c6f78204163636f756e74204d616e6167657220637265617465642062792069633377306c663220616e642063",
    "6f6e74696e756564206279206e696363646576732040206769746875622e636f6d202e2e2e2e2e2e2e31313131313131",
    "3131313131313131313232323232323232323232323232323232323232323232327c581fffcfc958230e119143345fcc",
    "b2c84b",
);
/// The `device` wrapper of an AccountData.key: lowercase hex of
/// `b01_fixture_master()` encrypted with sha512(B01_FIXTURE_DEVICE_SECRET).
const B01_KEYFILE_DEVICE_BLOB_HEX: &str = concat!(
    "526f626c6f78204163636f756e74204d616e6167657220637265617465642062792069633377306c6632322040206769",
    "746875622e636f6d202e2e2e2e2e2e2e4141414141414141414141414141414142424242424242424242424242424242",
    "4242424242424242d0f8f3df6b11ec59ebea364cafe86f2dc7c8967cf435f8e04124516f4255b71f47484effd607cb64",
    "556a7cd218cfbff70d3e15f6134a9bea57e1ad5b43e6e11ad0545e64cd5bd05337149201dd60d574",
);
/// An "Export accounts" file protected with `B01_EXPORT_PASSWORD` (same format
/// as the vault): salt [0x51; 16], nonce [0x52; 24], content B01_PLAIN_V4.
const B01_EXPORT_HEX: &str = concat!(
    "526f626c6f78204163636f756e74204d616e6167657220637265617465642062792069633377306c6632322040206769",
    "746875622e636f6d202e2e2e2e2e2e2e5151515151515151515151515151515152525252525252525252525252525252",
    "525252525252525248602a7961e2b4ed6d63a030f5949bcba223bb3e41571d584a90b5feb16a544fcf648803bbf2750f",
    "19e2a73e96ccbe9fd019fd44a049e2b95af2b9ae144d510439d0f37c7c524b61794ef6a9ca9d1d6a4f444d1bb082f076",
    "8164ca7f07eb4bc1a6daf4c3ee86c639d47c3d799e0e15555947a24f2c2959cf30a360b5087ca9f912ef59ed9ba10a49",
    "f7110d150160a577e2d28e1ce186e3ee4f4327427fc6a7f7f2eb74627ec4841c4436a00b27945238a3f1077f3e403196",
    "8e45eab47d949061c6b0d4bb5d1dc2c3092206b6d5cf319f1f92d6dd37a38f99feb0bec8b18c9e41ba38fb23a9ffe96b",
    "b316907835be91516a739b40758e8a31cb6abce7ceae382826f928cfebac61dea7e130428c37bd7c6b4a22d66dbc1e24",
    "35fab5f8c2570cc6f2f8b54db4bb40bf7ff3a0053d51fd057fcbe0348d73c5009756e35734d2752b262ca48faa492b8c",
    "5281a5becb122909bb65df24c05ce7e18ba552cf8783a6dbdc8d00352ec1472159c1354a422971e9278542cd3cf6ac2d",
    "76b8d44768949c5494baf85515212bfb330b1cd927c6c60ac99dca178cbc6fa456668a12176c5217c03ba99f2ce7d6cf",
    "f4e7fbd38a788999195e92f6a0bc2b41d79d614d6944649fac02adc989ea2195e9422310e11874a004ef330247539f0e",
    "6f85d69592b1fdb41cdd4504484c556b0bf95dda5c32610ecf0783329994b56e9edefdb92471d7f0381b3ff685c260dd",
    "ef0f659ab260a48bfcb51edefd12a42d9cf080a1e1cac23e3ff9defb9cbb18bc3c045f71c9b7c542df4af0f1cf6ffb16",
    "9d18870ca617ff78e7eb967334634864507e6b3d592a6d7835164b9501b5487702d17228a084ccebcd38524846b4c582",
    "632fedb7f1bd756183c46c2623deb3be18d3b501a3096004a9fc3c8388250c324ecbd99fbc73fa4a40c5d2f835",
);

/// The file the old libsodium build wrote (28/09/2026), password
/// "senha-de-teste-123", content {"conta":"exemplo"}.
const B01_LIBSODIUM_HEX: &str = concat!(
    "526f626c6f78204163636f756e74204d616e6167657220637265617465",
    "642062792069633377306c6632322040206769746875622e636f6d202e",
    "2e2e2e2e2e2e3318a1cea96e639b8aba7f5097146d81b000561f5399cc5",
    "1a6a5f4454002a0b2a24e0c214eae6f03c1e11e381770ac2f23c272e9c79",
    "41fdcae4c9c43b0bd1e1ea56bb6a0993582b64fee13"
);

fn b01_unhex(hex: &str) -> Vec<u8> {
    assert!(hex.len() % 2 == 0, "odd hex");
    (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).expect("hex"))
        .collect()
}

fn b01_hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{:02x}", b)).collect()
}

fn b01_sha512(text: &str) -> Vec<u8> {
    use sha2::Digest;
    sha2::Sha512::digest(text.as_bytes()).to_vec()
}

/// A fresh folder under the system temp folder, removed on drop. The contract
/// never touches the real data folder.
struct B01Dir(std::path::PathBuf);

impl B01Dir {
    fn new(tag: &str) -> Self {
        let nanos = std::time::UNIX_EPOCH.elapsed().map_or(0, |since| since.as_nanos());
        let dir = std::env::temp_dir().join(format!("b01-contract-{tag}-{nanos}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("temp dir");
        Self(dir)
    }
    fn path(&self, name: &str) -> std::path::PathBuf {
        self.0.join(name)
    }
}

impl Drop for B01Dir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}
