package com.hawpetoss.stratemod;

import android.app.Notification;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.os.Parcelable;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import java.util.ArrayDeque;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

/** Hears new text notifications (once Notification access is on) and hands them to PhonePlugin to be read aloud. */
public class TextListener extends NotificationListenerService {

    static final Set<String> MESSAGING = new HashSet<>(
        Arrays.asList(
            "com.google.android.apps.messaging",
            "com.samsung.android.messaging",
            "com.android.mms",
            "com.android.messaging",
            "com.motorola.messaging",
            "com.oneplus.mms",
            "com.textra",
            "com.verizon.messaging.vzmsgs",
            "com.facebook.orca",
            "com.facebook.mlite",
            "com.whatsapp",
            "org.thoughtcrime.securesms"
        )
    );
    private static final int REMEMBER = 64;
    private final ArrayDeque<String> seen = new ArrayDeque<>();

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        Notification n = sbn.getNotification();
        if (n == null || getPackageName().equals(sbn.getPackageName())) return;
        // Chat apps not on the list still mark their texts as messages, or use Android's conversation layout.
        boolean messaging = MESSAGING.contains(sbn.getPackageName())
            || Notification.CATEGORY_MESSAGE.equals(n.category)
            || "android.app.Notification$MessagingStyle".equals(n.extras.getString(Notification.EXTRA_TEMPLATE));
        if (!messaging || (n.flags & Notification.FLAG_GROUP_SUMMARY) != 0 || sbn.isOngoing()) return;
        Bundle x = n.extras;
        String from = str(x.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE));
        String sender = null;
        String body = null;
        long sent = n.when;
        Parcelable[] messages = x.getParcelableArray(Notification.EXTRA_MESSAGES);
        if (messages != null && messages.length > 0 && messages[messages.length - 1] instanceof Bundle) {
            Bundle last = (Bundle) messages[messages.length - 1];
            body = str(last.getCharSequence("text"));
            sender = str(last.getCharSequence("sender"));
            sent = last.getLong("time", sent);
        }
        if (body == null) body = str(x.getCharSequence(Notification.EXTRA_TEXT));
        if (sender == null) sender = str(x.getCharSequence(Notification.EXTRA_TITLE));
        if (from == null) from = sender;
        else if (sender != null && !sender.equals(from)) from = sender + " in " + from;
        if (body == null || from == null) return;
        // The same message posted again (an updated notification) has the same send time; a repeat sent later doesn't.
        String key = sbn.getPackageName() + "|" + from + "|" + body + "|" + sent;
        if (seen.contains(key)) return;
        seen.addLast(key);
        if (seen.size() > REMEMBER) seen.removeFirst();
        PhonePlugin.text(sbn.getPackageName(), appName(sbn.getPackageName()), from, body, sbn.getPostTime());
    }

    private String appName(String pkg) {
        try {
            PackageManager pm = getPackageManager();
            return pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString();
        } catch (PackageManager.NameNotFoundException e) {
            return pkg;
        }
    }

    private static String str(CharSequence s) {
        if (s == null) return null;
        String t = s.toString().trim();
        return t.isEmpty() ? null : t;
    }
}
