package app.notebook;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import java.io.IOException;
import java.security.GeneralSecurityException;
import java.security.InvalidKeyException;
import java.security.KeyStore;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Encrypts what must not be readable outside this app on this phone (sign-in tokens). The key never
 * leaves the phone's key store: on another phone, or once it is gone, nothing opens any more.
 */
final class Secrets {
  private static final String STORE = "AndroidKeyStore", NAME = "secrets";
  private static final int NONCE = 12;

  private Secrets() {}

  private static KeyStore store() throws GeneralSecurityException, IOException {
    KeyStore store = KeyStore.getInstance(STORE);
    store.load(null);
    return store;
  }

  private static SecretKey newKey() throws GeneralSecurityException {
    KeyGenerator maker = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE);
    maker.init(new KeyGenParameterSpec.Builder(NAME, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build());
    return maker.generateKey();
  }

  private static Cipher cipher() throws GeneralSecurityException { return Cipher.getInstance("AES/GCM/NoPadding"); }

  /** The nonce (the key store makes a new one each time), then the encrypted bytes. */
  static synchronized byte[] seal(byte[] plain) throws GeneralSecurityException, IOException {
    Cipher cipher = cipher();
    try {
      SecretKey key = (SecretKey) store().getKey(NAME, null);
      cipher.init(Cipher.ENCRYPT_MODE, key == null ? newKey() : key);
    } catch (InvalidKeyException | java.security.UnrecoverableKeyException error) {
      // The phone cannot use its old key any more. What it closed is lost anyway; a new one takes its name.
      cipher.init(Cipher.ENCRYPT_MODE, newKey());
    }
    byte[] nonce = cipher.getIV(), closed = cipher.doFinal(plain), all = Arrays.copyOf(nonce, NONCE + closed.length);
    System.arraycopy(closed, 0, all, NONCE, closed.length);
    return all;
  }

  /** Fails when the key is not the one that closed it, or a byte was changed. */
  static synchronized byte[] open(byte[] all) throws GeneralSecurityException, IOException {
    SecretKey key = (SecretKey) store().getKey(NAME, null);
    if (key == null || all.length < NONCE) throw new InvalidKeyException();
    Cipher cipher = cipher();
    cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, all, 0, NONCE));
    return cipher.doFinal(all, NONCE, all.length - NONCE);
  }
}
