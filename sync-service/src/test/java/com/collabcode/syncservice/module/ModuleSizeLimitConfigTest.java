package com.collabcode.syncservice.module;

import com.collabcode.syncservice.room.RoomStore;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * US-63 (NFR15, DR3): the module size limit is read from configuration, never hard-coded.
 */
class ModuleSizeLimitConfigTest {

    private final ApplicationContextRunner runner = new ApplicationContextRunner()
            .withBean(RoomStore.class)
            .withBean(ModuleService.class);

    @Test
    void usesTheMarkedDefaultWhenNothingIsConfigured() {
        runner.run(ctx -> assertThat(ctx.getBean(ModuleService.class).maxModuleSizeBytes())
                .isEqualTo(1_048_576L));
    }

    @Test
    void readsTheConfiguredValue() {
        runner.withPropertyValues("app.room.limits.max-module-size-bytes=2048")
                .run(ctx -> assertThat(ctx.getBean(ModuleService.class).maxModuleSizeBytes())
                        .isEqualTo(2048L));
    }
}
