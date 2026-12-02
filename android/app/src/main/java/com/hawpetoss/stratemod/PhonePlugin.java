package com.hawpetoss.stratemod;

import android.Manifest;
import android.accounts.Account;
import android.accounts.AccountManager;
import android.content.ContentProviderOperation;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.ContactsContract;
import android.provider.ContactsContract.CommonDataKinds;
import android.provider.Settings;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** Contacts (read, and save to the phone's Google account), phone calls and reading incoming texts aloud. */
@CapacitorPlugin(
    name = "Phone",
    permissions = {
        @Permission(strings = { Manifest.permission.READ_CONTACTS, Manifest.permission.WRITE_CONTACTS }, alias = "contacts"),
        @Permission(strings = { Manifest.permission.CALL_PHONE }, alias = "phone"),
    }
)
public class PhonePlugin extends Plugin {

    static final String GOOGLE = "com.google";
    private static volatile PhonePlugin current;
    private final ExecutorService work = Executors.newSingleThreadExecutor();

    @Override
    public void load() {
        current = this;
    }

    /** Called by TextListener for every new text. Kept until the app's code is listening. */
    static void text(String app, String appName, String from, String body, long at) {
        PhonePlugin p = current;
        if (p == null) return;
        JSObject o = new JSObject();
        o.put("app", app);
        o.put("appName", appName);
        o.put("from", from);
        o.put("text", body);
        o.put("at", at);
        p.notifyListeners("text", o, true);
    }

    @PluginMethod
    public void listContacts(PluginCall call) {
        if (getPermissionState("contacts") != PermissionState.GRANTED) {
            requestPermissionForAlias("contacts", call, "afterContactsForList");
            return;
        }
        work.execute(() -> list(call));
    }

    @PermissionCallback
    private void afterContactsForList(PluginCall call) {
        if (getPermissionState("contacts") != PermissionState.GRANTED) {
            call.reject("Contacts permission was denied", "DENIED");
            return;
        }
        work.execute(() -> list(call));
    }

    private void list(PluginCall call) {
        String[] cols = {
            CommonDataKinds.Phone.CONTACT_ID,
            CommonDataKinds.Phone.DISPLAY_NAME,
            CommonDataKinds.Phone.NUMBER,
            CommonDataKinds.Phone.TYPE,
            CommonDataKinds.Phone.LABEL,
        };
        Map<String, JSObject> people = new LinkedHashMap<>();
        try (Cursor c = getContext().getContentResolver().query(CommonDataKinds.Phone.CONTENT_URI, cols, null, null, null)) {
            while (c != null && c.moveToNext()) {
                String id = c.getString(0);
                String name = c.getString(1);
                String number = c.getString(2);
                if (name == null || number == null) continue;
                JSObject person = people.get(id);
                if (person == null) {
                    person = new JSObject();
                    person.put("id", id);
                    person.put("name", name);
                    person.put("phones", new JSArray());
                    people.put(id, person);
                }
                JSObject phone = new JSObject();
                phone.put("number", number);
                CharSequence label = CommonDataKinds.Phone.getTypeLabel(getContext().getResources(), c.getInt(3), c.getString(4));
                phone.put("label", label == null ? "" : label.toString().toLowerCase());
                ((JSArray) person.get("phones")).put(phone);
            }
        } catch (Exception e) {
            call.reject("Couldn't read contacts: " + e.getMessage(), "FAILED");
            return;
        }
        JSArray all = new JSArray();
        for (JSObject p : people.values()) all.put(p);
        JSObject out = new JSObject();
        out.put("contacts", all);
        call.resolve(out);
    }

    @PluginMethod
    public void saveContact(PluginCall call) {
        if (call.getString("name", "").trim().isEmpty() || call.getString("phone", "").trim().isEmpty()) {
            call.reject("A contact needs a name and a phone number", "BAD_INPUT");
            return;
        }
        if (getPermissionState("contacts") != PermissionState.GRANTED) {
            requestPermissionForAlias("contacts", call, "afterContactsForSave");
            return;
        }
        work.execute(() -> save(call));
    }

    @PermissionCallback
    private void afterContactsForSave(PluginCall call) {
        if (getPermissionState("contacts") != PermissionState.GRANTED) {
            call.reject("Contacts permission was denied", "DENIED");
            return;
        }
        work.execute(() -> save(call));
    }

    private void save(PluginCall call) {
        String name = call.getString("name", "").trim();
        String phone = call.getString("phone", "").trim();
        String address = call.getString("address", "").trim();
        String account = googleAccount();
        ArrayList<ContentProviderOperation> ops = new ArrayList<>();
        ops.add(
            ContentProviderOperation.newInsert(ContactsContract.RawContacts.CONTENT_URI)
                .withValue(ContactsContract.RawContacts.ACCOUNT_TYPE, account == null ? null : GOOGLE)
                .withValue(ContactsContract.RawContacts.ACCOUNT_NAME, account)
                .build()
        );
        ops.add(data(CommonDataKinds.StructuredName.CONTENT_ITEM_TYPE).withValue(CommonDataKinds.StructuredName.DISPLAY_NAME, name).build());
        ops.add(data(CommonDataKinds.Organization.CONTENT_ITEM_TYPE).withValue(CommonDataKinds.Organization.COMPANY, name).build());
        ops.add(
            data(CommonDataKinds.Phone.CONTENT_ITEM_TYPE)
                .withValue(CommonDataKinds.Phone.NUMBER, phone)
                .withValue(CommonDataKinds.Phone.TYPE, CommonDataKinds.Phone.TYPE_WORK)
                .build()
        );
        if (!address.isEmpty()) {
            ops.add(
                data(CommonDataKinds.StructuredPostal.CONTENT_ITEM_TYPE)
                    .withValue(CommonDataKinds.StructuredPostal.FORMATTED_ADDRESS, address)
                    .withValue(CommonDataKinds.StructuredPostal.TYPE, CommonDataKinds.StructuredPostal.TYPE_WORK)
                    .build()
            );
        }
        try {
            getContext().getContentResolver().applyBatch(ContactsContract.AUTHORITY, ops);
        } catch (Exception e) {
            call.reject("Couldn't save the contact: " + e.getMessage(), "FAILED");
            return;
        }
        JSObject out = new JSObject();
        out.put("account", account);
        call.resolve(out);
    }

    private static ContentProviderOperation.Builder data(String mime) {
        return ContentProviderOperation.newInsert(ContactsContract.Data.CONTENT_URI)
            .withValueBackReference(ContactsContract.Data.RAW_CONTACT_ID, 0)
            .withValue(ContactsContract.Data.MIMETYPE, mime);
    }

    /** The Google account most of the phone's contacts are in, so new ones sync to Gmail; null if there is none. */
    private String googleAccount() {
        ContentResolver cr = getContext().getContentResolver();
        Map<String, Integer> counts = new HashMap<>();
        try (
            Cursor c = cr.query(
                ContactsContract.RawContacts.CONTENT_URI,
                new String[] { ContactsContract.RawContacts.ACCOUNT_NAME },
                ContactsContract.RawContacts.ACCOUNT_TYPE + " = ? AND " + ContactsContract.RawContacts.DELETED + " = 0",
                new String[] { GOOGLE },
                null
            )
        ) {
            while (c != null && c.moveToNext()) {
                String n = c.getString(0);
                if (n != null) counts.merge(n, 1, Integer::sum);
            }
        } catch (Exception ignored) {
            // No readable contacts: fall through to the account list.
        }
        String best = null;
        for (Map.Entry<String, Integer> e : counts.entrySet()) if (best == null || e.getValue() > counts.get(best)) best = e.getKey();
        if (best != null) return best;
        Account[] accounts = AccountManager.get(getContext()).getAccountsByType(GOOGLE);
        return accounts.length > 0 ? accounts[0].name : null;
    }

    @PluginMethod
    public void call(PluginCall call) {
        String number = call.getString("number", "").replaceAll("[^0-9+*#,;]", "");
        if (number.isEmpty()) {
            call.reject("No phone number", "BAD_INPUT");
            return;
        }
        if (getPermissionState("phone") == PermissionState.GRANTED) {
            dial(call, number, true);
        } else if (call.getBoolean("ask", true)) {
            requestPermissionForAlias("phone", call, "afterPhone");
        } else {
            dial(call, number, false);
        }
    }

    @PermissionCallback
    private void afterPhone(PluginCall call) {
        String number = call.getString("number", "").replaceAll("[^0-9+*#,;]", "");
        dial(call, number, getPermissionState("phone") == PermissionState.GRANTED);
    }

    private void dial(PluginCall call, String number, boolean direct) {
        Intent i = new Intent(direct ? Intent.ACTION_CALL : Intent.ACTION_DIAL, Uri.parse("tel:" + Uri.encode(number)));
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(i);
        } catch (Exception e) {
            call.reject("Couldn't start the call: " + e.getMessage(), "FAILED");
            return;
        }
        JSObject out = new JSObject();
        out.put("how", direct ? "direct" : "dialer");
        call.resolve(out);
    }

    @PluginMethod
    public void textAccess(PluginCall call) {
        JSObject out = new JSObject();
        out.put("enabled", NotificationManagerCompat.getEnabledListenerPackages(getContext()).contains(getContext().getPackageName()));
        call.resolve(out);
    }

    @PluginMethod
    public void openTextAccess(PluginCall call) {
        Intent i = new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
        call.resolve();
    }
}
