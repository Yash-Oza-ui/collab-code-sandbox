package com.collabcode.execution.lookup;

import com.collabcode.execution.snapshot.MemberInfo;
import com.collabcode.execution.snapshot.SnapshotModule;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * In-memory stub for WorkspaceModuleLookup (T-19, US-51).
 */
@Component
@Profile("stub-permissions")
public class StubWorkspaceModuleLookup implements WorkspaceModuleLookup {

    private final List<SnapshotModule> modules = new ArrayList<>();

    public StubWorkspaceModuleLookup() {
        reset();
    }

    public void setModules(List<SnapshotModule> newModules) {
        modules.clear();
        if (newModules != null) {
            modules.addAll(newModules);
        }
    }

    public void reset() {
        modules.clear();
        MemberInfo ada = new MemberInfo("m_7a3c9f", "Ada");
        MemberInfo lin = new MemberInfo("m_4b19d2", "Lin");

        modules.add(new SnapshotModule(
                "mod_9Qx7mBvA2nR0",
                "main.py",
                "from helper import add\nprint(add(2, 3))\n",
                4,
                ada,
                ada,
                "2026-11-01T10:12:04.118Z"
        ));
        modules.add(new SnapshotModule(
                "mod_5Lm8Np2Qr4St",
                "helper.py",
                "def add(a, b):\n    return a + b\n",
                2,
                ada,
                lin,
                "2026-11-01T10:14:51.733Z"
        ));
    }

    @Override
    public List<SnapshotModule> lookupModules(String roomId) {
        return Collections.unmodifiableList(modules);
    }
}
