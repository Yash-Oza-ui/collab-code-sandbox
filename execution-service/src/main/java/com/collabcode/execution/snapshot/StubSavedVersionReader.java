package com.collabcode.execution.snapshot;

import com.collabcode.execution.exception.ModuleNotFoundException;
import com.collabcode.execution.exception.ModuleNotRunnableException;
import com.collabcode.execution.exception.ModuleNotSavedException;
import com.collabcode.execution.exception.NoEntryFileException;
import com.collabcode.execution.exception.RoomServiceUnavailableException;
import com.collabcode.execution.model.SavedSource;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.List;

/**
 * Deterministic in-memory stub for SavedVersionReader (T-19, Jay).
 *
 * Reads all module versions together in one call (the one-call snapshot rule).
 * Returns ROOM_SERVICE_UNAVAILABLE (503) when simulated failure is active.
 */
@Component
@Profile("stub-permissions | stub-snapshot")
public class StubSavedVersionReader implements SavedVersionReader {

    private volatile boolean available = true;
    private volatile SnapshotResult customSnapshot = null;

    public void setAvailable(boolean available) {
        this.available = available;
    }

    public void setCustomSnapshot(SnapshotResult customSnapshot) {
        this.customSnapshot = customSnapshot;
    }

    public void reset() {
        this.available = true;
        this.customSnapshot = null;
    }

    @Override
    public SnapshotResult readSnapshot(String roomId, SavedSource source) {
        if (!available || "service-unavailable".equalsIgnoreCase(roomId)) {
            throw new RoomServiceUnavailableException(null);
        }

        if (customSnapshot != null) {
            return customSnapshot;
        }

        MemberInfo ada = new MemberInfo("m_7a3c9f", "Ada");
        MemberInfo lin = new MemberInfo("m_4b19d2", "Lin");

        if ("module".equalsIgnoreCase(source.getTarget())) {
            String modId = source.getModule_id() != null ? source.getModule_id() : "mod_default";
            if (modId.contains("not_runnable")) {
                throw new ModuleNotRunnableException(null, "Module '" + modId + "' is not marked runnable.");
            }
            if (modId.contains("not_saved") || modId.contains("never_saved")) {
                throw new ModuleNotSavedException(null, "Module '" + modId + "' has never been saved. Save it first.");
            }
            if (modId.contains("not_found")) {
                throw new ModuleNotFoundException(null, "Module '" + modId + "' not found.");
            }
            SnapshotModule mod = new SnapshotModule(
                    modId,
                    "main.py",
                    "print(\"hello from saved module\")\n",
                    1,
                    ada,
                    ada,
                    "2026-11-01T10:12:04.118Z"
            );
            SnapshotResult snap = new SnapshotResult(roomId, "main.py", List.of(mod));
            snap.setWorkspace_modules(List.of(mod));
            return snap;
        }

        // target: "entry"
        if (roomId != null && roomId.contains("no-entry")) {
            throw new NoEntryFileException(null, "No entry file is set.");
        }

        boolean failingRoom = roomId != null && roomId.contains("failing");
        List<SnapshotModule> modules = new ArrayList<>();
        SnapshotModule mainMod = new SnapshotModule(
                "mod_9Qx7mBvA2nR0",
                "main.py",
                failingRoom
                        ? "from helper import add\nprint(add(2, 0))\n"
                        : "from helper import add\nprint(add(2, 3))\n",
                4,
                ada,
                ada,
                "2026-11-01T10:12:04.118Z"
        );
        SnapshotModule helperMod = new SnapshotModule(
                "mod_5Lm8Np2Qr4St",
                "helper.py",
                failingRoom
                        ? "def add(a, b):\n    return a // b\n"
                        : "def add(a, b):\n    return a + b\n",
                2,
                ada,
                lin,
                "2026-11-01T10:14:51.733Z"
        );

        if ("all".equals(source.getModule_ids())) {
            modules.add(mainMod);
            modules.add(helperMod);
        } else if (source.getModule_ids() instanceof List<?> list) {
            for (Object id : list) {
                String idStr = String.valueOf(id);
                if (idStr.contains("not_found")) {
                    throw new ModuleNotFoundException(null, "Module not found: " + idStr);
                }
                if (idStr.contains("not_saved") || idStr.contains("never_saved")) {
                    throw new ModuleNotSavedException(null, "Module '" + idStr + "' has never been saved. Save it first.");
                }
                if ("mod_5Lm8Np2Qr4St".equals(id)) {
                    modules.add(helperMod);
                } else if ("mod_9Qx7mBvA2nR0".equals(id)) {
                    modules.add(mainMod);
                } else {
                    modules.add(new SnapshotModule(
                            idStr,
                            "module_" + idStr + ".py",
                            "print(\"hello from \" + '" + idStr + "')\n",
                            1,
                            ada,
                            ada,
                            "2026-11-01T10:12:04.118Z"
                    ));
                }
            }
        } else {
            modules.add(mainMod);
        }

        // T-17 V2.8 invariant: the entry file (main.py) must always be included in the returned snapshot
        boolean hasEntry = modules.stream().anyMatch(m -> "main.py".equalsIgnoreCase(m.getName()));
        if (!hasEntry) {
            modules.add(0, mainMod);
        }

        SnapshotResult snap = new SnapshotResult(roomId, "main.py", modules);
        List<SnapshotModule> allWorkspace = new ArrayList<>(List.of(mainMod, helperMod));
        for (SnapshotModule m : modules) {
            if (allWorkspace.stream().noneMatch(w -> w.getModule_id().equals(m.getModule_id()))) {
                allWorkspace.add(m);
            }
        }
        snap.setWorkspace_modules(allWorkspace);
        return snap;
    }
}

