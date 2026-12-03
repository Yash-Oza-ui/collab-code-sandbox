package com.collabcode.syncservice.room;

import java.text.Normalizer;
import java.util.Locale;

/** Display-name comparison key (FR42), shared by the join check and the database. */
public final class DisplayNames {

    private DisplayNames() {
    }

    /**
     * Comparison key only: keep the display spelling unchanged in the roster.
     * Locale-independent case matching also treats full-width Unicode variants
     * like "Ａｄａ" as the same name as "Ada". The database stores this key in
     * {@code room_member.display_name_key}, so its unique index matches the
     * in-memory check exactly.
     */
    public static String key(String name) {
        return Normalizer.normalize(name.strip(), Normalizer.Form.NFKC)
                .toLowerCase(Locale.ROOT);
    }
}
