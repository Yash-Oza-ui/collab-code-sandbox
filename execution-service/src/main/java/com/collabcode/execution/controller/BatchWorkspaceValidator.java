package com.collabcode.execution.controller;

import com.collabcode.execution.exception.InvalidRequestException;
import com.collabcode.execution.model.RunFile;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

/** Shared validation for failing-input workspace forwarding and internal batches. */
final class BatchWorkspaceValidator {
    private BatchWorkspaceValidator() {}

    static RunFile validate(String requestId, String language, List<RunFile> files, String entry) {
        if (files == null || files.isEmpty() || entry == null || entry.isBlank()) {
            throw new InvalidRequestException(requestId, "Workspace files and entry are required.");
        }
        Set<String> names = new HashSet<>();
        RunFile entryFile = null;
        for (RunFile file : files) {
            if (file == null || file.getName() == null || file.getContent() == null) {
                throw new InvalidRequestException(requestId, "Invalid workspace file.");
            }
            String name = file.getName();
            String lower = name.toLowerCase(Locale.ROOT);
            boolean extension = switch (language.toLowerCase(Locale.ROOT)) {
                case "python" -> lower.endsWith(".py");
                case "javascript" -> lower.endsWith(".js");
                case "java" -> lower.endsWith(".java");
                case "cpp" -> lower.endsWith(".cpp") || lower.endsWith(".cc") || lower.endsWith(".cxx") || lower.endsWith(".h") || lower.endsWith(".hpp");
                case "c" -> lower.endsWith(".c") || lower.endsWith(".h");
                default -> false;
            };
            if (name.isBlank() || name.startsWith("-") || name.contains("/") || name.contains("\\") || name.contains("..") || name.chars().anyMatch(Character::isISOControl) || !extension || !names.add(name)) {
                throw new InvalidRequestException(requestId, "Invalid or duplicate workspace file name.");
            }
            if (entry.equals(name)) entryFile = file;
        }
        if (entryFile == null || entryFile.getContent().isBlank()) {
            throw new InvalidRequestException(requestId, "Workspace entry must name a non-empty file.");
        }
        return entryFile;
    }
}
