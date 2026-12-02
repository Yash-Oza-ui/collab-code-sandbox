package com.collabcode.syncservice.persistence;

import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;

/**
 * Test-only opt-out from the database, for older Spring tests whose fixtures put
 * rooms, members or modules straight into memory (for example the same room id
 * in every test of a class, or a Pair room with a language). Those fixtures cannot
 * exist in the database (unique room ids, CHECK and foreign-key rules), and the
 * tests check controller behaviour, not storage. Every other Spring test, and the
 * tests in this package, run against the real PostgreSQL database.
 */
@TestConfiguration(proxyBeanMethods = false)
public class InMemoryOnlyPersistence {

    @Bean
    @Primary
    RoomPersistence inMemoryOnlyRoomPersistence() {
        return NoOpRoomPersistence.INSTANCE;
    }
}
