// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

package org.itsatlas.ear;

import android.content.Intent;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import android.os.RemoteException;
import android.speech.RecognitionService;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Collections;

/**
 * Stands in for Android's own speech recognition on the simulated phone, which has none (start.sh). It knows no words:
 * it says how many seconds of somebody speaking there were in the sound that PM gave it.
 */
public class Ear extends RecognitionService {
  private volatile int last;

  @Override
  protected void onStartListening(Intent intent, Callback to) {
    ParcelFileDescriptor sound =
        intent.getParcelableExtra(RecognizerIntent.EXTRA_AUDIO_SOURCE, ParcelFileDescriptor.class);
    int mine = ++last;
    new Thread(() -> listen(sound, to, mine)).start();
  }

  private void listen(ParcelFileDescriptor sound, Callback to, int mine) {
    try {
      if (sound == null) {
        to.error(SpeechRecognizer.ERROR_AUDIO);
        return;
      }
      to.readyForSpeech(new Bundle());
      int tenths = 0;
      try (InputStream in = new ParcelFileDescriptor.AutoCloseInputStream(sound)) {
        byte[] piece = new byte[3200];
        for (int got = in.readNBytes(piece, 0, piece.length);
            got > 0 && mine == last;
            got = in.readNBytes(piece, 0, piece.length)) {
          if (!loud(piece, got)) continue;
          tenths++;
          if (tenths % 10 == 0) to.partialResults(words("so far " + tenths / 10));
        }
      } catch (IOException e) {
        to.error(SpeechRecognizer.ERROR_AUDIO);
        return;
      }
      if (mine != last) return;
      to.segmentResults(words("heard " + tenths / 10 + " seconds"));
      to.endOfSegmentedSession();
    } catch (RemoteException e) {
      // PM has gone.
    }
  }

  private static boolean loud(byte[] piece, int size) {
    long sum = 0;
    for (int i = 0; i + 1 < size; i += 2) {
      sum += Math.abs((piece[i + 1] << 8) | (piece[i] & 255));
    }
    return sum / (size / 2) > 300;
  }

  private static Bundle words(String words) {
    Bundle result = new Bundle();
    result.putStringArrayList(
        SpeechRecognizer.RESULTS_RECOGNITION, new ArrayList<>(Collections.singletonList(words)));
    return result;
  }

  @Override
  protected void onCancel(Callback to) {
    last++;
  }

  /** PM ends the sound, and that is the end. */
  @Override
  protected void onStopListening(Callback to) {}
}
