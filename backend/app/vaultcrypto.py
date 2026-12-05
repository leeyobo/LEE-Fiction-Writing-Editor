"""客户端加密：AES-256-GCM 分块加密，口令经 scrypt 派生密钥。"""

from __future__ import annotations

import os
import struct
from pathlib import Path

MAGIC = b"LEEENC01"
CHUNK = 1024 * 1024
HEADER_LEN = len(MAGIC) + 16 + 8
TAG = 16


class CryptoError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def _derive(passphrase: str, salt: bytes) -> bytes:
    from cryptography.hazmat.primitives.kdf.scrypt import Scrypt

    return Scrypt(salt=salt, length=32, n=2**15, r=8, p=1).derive(passphrase.encode("utf-8"))


def _nonce(prefix: bytes, counter: int) -> bytes:
    return prefix + struct.pack(">I", counter)


def encrypt_file(passphrase: str, source: Path, destination: Path) -> None:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    salt, prefix = os.urandom(16), os.urandom(8)
    header = MAGIC + salt + prefix
    aes = AESGCM(_derive(passphrase, salt))
    total = Path(source).stat().st_size
    with open(source, "rb") as reader, open(destination, "wb") as writer:
        writer.write(header)
        counter, done = 0, 0
        while True:
            chunk = reader.read(CHUNK)
            done += len(chunk)
            last = done >= total
            writer.write(aes.encrypt(_nonce(prefix, counter), chunk, header + (b"\x01" if last else b"\x00")))
            counter += 1
            if last:
                break


def decrypt_file(passphrase: str, source: Path, destination: Path) -> None:
    from cryptography.exceptions import InvalidTag
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    try:
        with open(source, "rb") as reader, open(destination, "wb") as writer:
            header = reader.read(HEADER_LEN)
            if len(header) != HEADER_LEN or not header.startswith(MAGIC):
                raise CryptoError("REMOTE_BAD_FORMAT", "不是有效的加密备份")
            salt, prefix = header[8:24], header[24:32]
            aes = AESGCM(_derive(passphrase, salt))
            size = Path(source).stat().st_size - HEADER_LEN
            read, counter = 0, 0
            while read < size or counter == 0:
                chunk = reader.read(CHUNK + TAG)
                read += len(chunk)
                last = read >= size
                try:
                    writer.write(aes.decrypt(_nonce(prefix, counter), chunk, header + (b"\x01" if last else b"\x00")))
                except InvalidTag as exc:
                    raise CryptoError("REMOTE_WRONG_PASSPHRASE", "口令错误，或数据已被篡改") from exc
                counter += 1
                if last:
                    break
    except CryptoError:
        Path(destination).unlink(missing_ok=True)
        raise


def encrypt_bytes(passphrase: str, data: bytes) -> bytes:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    salt, prefix = os.urandom(16), os.urandom(8)
    header = MAGIC + salt + prefix
    return header + AESGCM(_derive(passphrase, salt)).encrypt(_nonce(prefix, 0), data, header + b"\x01")


def decrypt_bytes(passphrase: str, blob: bytes) -> bytes:
    from cryptography.exceptions import InvalidTag
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM

    if len(blob) < HEADER_LEN + TAG or not blob.startswith(MAGIC):
        raise CryptoError("REMOTE_BAD_FORMAT", "不是有效的加密数据")
    header = blob[:HEADER_LEN]
    try:
        return AESGCM(_derive(passphrase, header[8:24])).decrypt(
            _nonce(header[24:32], 0), blob[HEADER_LEN:], header + b"\x01"
        )
    except InvalidTag as exc:
        raise CryptoError("REMOTE_WRONG_PASSPHRASE", "口令错误，或数据已被篡改") from exc
