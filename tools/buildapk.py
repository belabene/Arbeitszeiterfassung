"""Baut die Arbeitszeit-APK aus der Original-APK neu zusammen:
- ersetzt classes3.dex und Web-Assets
- setzt android:debuggable im binären Manifest auf false
- richtet unkomprimierte Einträge auf 4 Byte aus (dex/so auf 4 KiB nicht nötig bei minSdk 24, aber 4 Byte Pflicht)
- signiert v1 (JAR) + v2 (APK Signature Scheme v2) mit RSA/SHA-256
Aufruf: python3 -I buildapk.py base.apk out.apk keystore.p12 passwort replacements_dir
replacements_dir enthält Dateien mit APK-Pfaden (z. B. classes3.dex, assets/app.js ...).
"""
import sys, os, io, struct, zipfile, hashlib, base64, zlib
from cryptography.hazmat.primitives.serialization import pkcs12, Encoding, pkcs7
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding

base, out, ks, pw, repl = sys.argv[1:6]

key, cert, _ = pkcs12.load_key_and_certificates(open(ks, 'rb').read(), pw.encode())
cert_der = cert.public_bytes(Encoding.DER)

# ---- Inhalte sammeln ----
src = zipfile.ZipFile(base)
entries = []  # (name, data, compress)
replacements = {}
for root, _, files in os.walk(repl):
    for f in files:
        p = os.path.join(root, f)
        replacements[os.path.relpath(p, repl).replace(os.sep, '/')] = open(p, 'rb').read()

def patch_manifest(d):
    d = bytearray(d)
    pos = 8; strings = []
    # Stringpool lesen
    t, hs, sz = struct.unpack_from('<HHI', d, pos)
    assert t == 1
    sc, stc, fl, so, sto = struct.unpack_from('<IIIII', d, pos + 8)
    # Resource-ID-Tabelle finden
    p = pos + sz; resids = []
    while p < len(d):
        t, hs, sz2 = struct.unpack_from('<HHI', d, p)
        if t == 0x180:
            n = (sz2 - hs) // 4
            resids = list(struct.unpack_from('<%dI' % n, d, p + hs))
        if t == 0x102:
            ac = struct.unpack_from('<H', d, p + 28)[0]
            ast = struct.unpack_from('<H', d, p + 24)[0]
            asz = struct.unpack_from('<H', d, p + 26)[0]
            for i in range(ac):
                a = p + 16 + ast + i * asz
                name = struct.unpack_from('<I', d, a + 4)[0]
                if name < len(resids) and resids[name] == 0x0101000f:  # android:debuggable
                    dt = d[a + 15]
                    assert dt == 0x12, dt
                    struct.pack_into('<I', d, a + 16, 0)
                    return bytes(d), True
        p += sz2
    return bytes(d), False

found_dbg = False
seen = set()
for info in src.infolist():
    n = info.filename
    if n.startswith('META-INF/') and n.split('/')[-1].upper().endswith(('.SF', '.RSA', '.DSA', '.EC', '.MF')):
        continue
    data = replacements.get(n, src.read(n))
    if n == 'AndroidManifest.xml':
        data, found_dbg = patch_manifest(data)
    entries.append((n, data, info.compress_type))
    seen.add(n)
for n, data in sorted(replacements.items()):
    if n not in seen:
        entries.append((n, data, zipfile.ZIP_DEFLATED))

# ---- v1: MANIFEST.MF / CERT.SF / CERT.RSA ----
def b64sha(b): return base64.b64encode(hashlib.sha256(b).digest()).decode()
def wrap(line):  # Manifest-Zeilen max. 72 Bytes
    b = line.encode(); out = [b[:70]]; b = b[70:]
    while b: out.append(b' ' + b[:69]); b = b[69:]
    return b'\r\n'.join(out) + b'\r\n'
main = b'Manifest-Version: 1.0\r\nCreated-By: 1.0 (Android)\r\n\r\n'
sections = []
for n, data, _ in entries:
    if n.endswith('/'): continue
    sec = wrap('Name: ' + n) + wrap('SHA-256-Digest: ' + b64sha(data)) + b'\r\n'
    sections.append(sec)
mf = main + b''.join(sections)
sf = (b'Signature-Version: 1.0\r\nCreated-By: 1.0 (Android)\r\n' + wrap('SHA-256-Digest-Manifest: ' + b64sha(mf)) +
      wrap('SHA-256-Digest-Manifest-Main-Attributes: ' + b64sha(main)) + b'X-Android-APK-Signed: 2\r\n\r\n')
for sec in sections:
    name_part = sec.split(b'SHA-256-Digest: ')[0]
    sf += name_part + wrap('SHA-256-Digest: ' + b64sha(sec)) + b'\r\n'
rsa = pkcs7.PKCS7SignatureBuilder().set_data(sf).add_signer(cert, key, hashes.SHA256()).sign(
    Encoding.DER, [pkcs7.PKCS7Options.DetachedSignature, pkcs7.PKCS7Options.NoCapabilities])
v1 = [('META-INF/MANIFEST.MF', mf, zipfile.ZIP_DEFLATED), ('META-INF/CERT.SF', sf, zipfile.ZIP_DEFLATED),
      ('META-INF/CERT.RSA', rsa, zipfile.ZIP_DEFLATED)]
entries = [e for e in entries if not e[0].startswith('META-INF/')] [:0] + v1 + entries

# ---- ZIP schreiben, unkomprimierte Einträge 4-Byte-ausgerichtet ----
buf = io.BytesIO()
zf = zipfile.ZipFile(buf, 'w')
for n, data, ct in entries:
    zi = zipfile.ZipInfo(n, date_time=(1981, 1, 1, 1, 1, 2))
    zi.compress_type = ct
    zi.external_attr = 0
    zi.create_system = 0
    if ct == zipfile.ZIP_STORED:
        off = buf.tell() + 30 + len(n.encode())
        pad = (-off) % 4
        if pad:
            zi.extra = struct.pack('<HH', 0xd935, max(pad - 4, 0) + 2) + b'\0' * (max(pad - 4, 0) + 2) if pad >= 4 else b''
            # einfache Variante: mit Nullbytes auffüllen
            zi.extra = b'\0' * pad
    zf.writestr(zi, data, compress_type=ct, compresslevel=9 if ct else None)
zf.close()
z = buf.getvalue()

# ---- v2-Signatur ----
eocd = z.rfind(b'PK\x05\x06')
cd_off = struct.unpack_from('<I', z, eocd + 16)[0]
s1, s3, s5 = z[:cd_off], z[cd_off:eocd], bytearray(z[eocd:])

def chunks(b):
    for i in range(0, len(b), 1 << 20):
        yield b[i:i + (1 << 20)]
def digest(parts):
    ds = []
    for p in parts:
        for c in chunks(p):
            ds.append(hashlib.sha256(b'\xa5' + struct.pack('<I', len(c)) + c).digest())
    return hashlib.sha256(b'\x5a' + struct.pack('<I', len(ds)) + b''.join(ds)).digest()

def lp(b): return struct.pack('<I', len(b)) + b
ALG = 0x0103  # RSASSA-PKCS1-v1_5 with SHA2-256
def build_block(dig):
    digests = lp(lp(struct.pack('<I', ALG) + lp(dig)))
    certs = lp(lp(cert_der))
    signed = digests + certs + lp(b'')
    sig = key.sign(signed, padding.PKCS1v15(), hashes.SHA256())
    sigs = lp(lp(struct.pack('<I', ALG) + lp(sig)))
    pub = cert.public_key().public_bytes(Encoding.DER, __import__('cryptography').hazmat.primitives.serialization.PublicFormat.SubjectPublicKeyInfo)
    signer = lp(signed) + sigs + lp(pub)
    v2 = lp(lp(signer))
    pair = struct.pack('<Q', 4 + len(v2)) + struct.pack('<I', 0x7109871a) + v2
    size = len(pair) + 8 + 16
    return struct.pack('<Q', size) + pair + struct.pack('<Q', size) + b'APK Sig Block 42'

# Digest wird mit EOCD berechnet, dessen CD-Offset auf den Signaturblock-Anfang zeigt (= cd_off)
dig = digest([s1, s3, bytes(s5)])
block = build_block(dig)
struct.pack_into('<I', s5, 16, cd_off + len(block))
open(out, 'wb').write(s1 + block + s3 + bytes(s5))
print('debuggable gefunden und auf false gesetzt:', found_dbg)
print('Einträge:', len(entries), 'Größe:', os.path.getsize(out))
