package com.stationinsight.navmate;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/**
 * Saves a file where the crew chooses (Downloads, Drive, a card), through
 * Android's own "save as" screen. A web page's download link does nothing
 * inside the app. Used by src/lib/saveFile.ts.
 *
 * Two calls, because Android keeps the options of the first one while the
 * "save as" screen is open and has no room for a long track there.
 */
@CapacitorPlugin(name = "SaveFile")
public class SaveFilePlugin extends Plugin {

    /** The one place the crew has just chosen: nothing else is ever written to. */
    private Uri chosen = null;

    @PluginMethod
    public void choose(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(call.getString("mime", "application/octet-stream"));
        intent.putExtra(Intent.EXTRA_TITLE, call.getString("name", "navmate"));
        try {
            startActivityForResult(call, intent, "onChosen");
        } catch (ActivityNotFoundException e) {
            call.reject("This phone has no app to save files with.");
        }
    }

    @ActivityCallback
    private void onChosen(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        chosen = result.getResultCode() == Activity.RESULT_OK && data != null ? data.getData() : null;
        JSObject answer = new JSObject();
        answer.put("chosen", chosen != null);
        call.resolve(answer);
    }

    @PluginMethod
    public void write(PluginCall call) {
        String text = call.getString("text");
        // The bytes of a picture.
        String base64 = call.getString("base64");
        Uri to = chosen;
        chosen = null;
        if (to == null || (text == null && base64 == null)) {
            call.reject("No place was chosen for the file.");
            return;
        }
        try (OutputStream out = getContext().getContentResolver().openOutputStream(to, "wt")) {
            if (out == null) throw new IOException("the place cannot be written to");
            out.write(base64 != null ? Base64.decode(base64, Base64.DEFAULT) : text.getBytes(StandardCharsets.UTF_8));
            out.flush();
        } catch (IOException | RuntimeException e) {
            // Never an empty file that looks like the real one.
            try {
                DocumentsContract.deleteDocument(getContext().getContentResolver(), to);
            } catch (Exception ignored) {
                // It stays, and the crew is told that it was not saved.
            }
            call.reject("The file could not be written: " + e.getMessage());
            return;
        }
        call.resolve();
    }
}
