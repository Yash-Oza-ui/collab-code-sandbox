package com.collabcode.syncservice.persistence;

import io.zonky.test.db.postgres.embedded.EmbeddedPostgres;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.env.EnvironmentPostProcessor;
import org.springframework.core.Ordered;
import org.springframework.core.env.ConfigurableEnvironment;
import org.springframework.core.env.MapPropertySource;

import java.io.IOException;
import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Test-only: gives every Spring application context started by a test its own,
 * empty PostgreSQL database (docs/decisions/persistence.md, Testing).
 *
 * <p>One real PostgreSQL 16 server per test JVM is started from Maven-downloaded
 * binaries (zonky embedded-postgres), so {@code mvn clean test} needs no Docker.
 * Each context gets a fresh database, so contexts cannot see each other's rooms,
 * and Flyway runs the real migrations into it.
 *
 * <p>Registered in {@code src/test/resources/META-INF/spring.factories}; it is not
 * on the production class path.
 */
public class EmbeddedPostgresTestDatabase implements EnvironmentPostProcessor, Ordered {

    private static final AtomicInteger DATABASES = new AtomicInteger();
    private static EmbeddedPostgres server;

    /** The shared server, started on first use and stopped when the JVM exits. */
    public static synchronized EmbeddedPostgres server() {
        if (server == null) {
            try {
                // Same error-logging settings as the docker-compose postgres service:
                // no row values or statements in the server log (NFR8.2).
                server = EmbeddedPostgres.builder()
                        .setServerConfig("log_error_verbosity", "terse")
                        .setServerConfig("log_min_error_statement", "panic")
                        .start();
            } catch (IOException e) {
                throw new IllegalStateException("Could not start embedded PostgreSQL for tests", e);
            }
            EmbeddedPostgres started = server;
            Runtime.getRuntime().addShutdownHook(new Thread(() -> {
                try {
                    started.close();
                } catch (IOException ignored) {
                    // JVM is exiting.
                }
            }));
        }
        return server;
    }

    /** Create a new empty database and return its JDBC URL. */
    public static String newDatabaseUrl() {
        EmbeddedPostgres pg = server();
        String name = "sync_test_" + DATABASES.incrementAndGet();
        try (Connection c = pg.getPostgresDatabase().getConnection();
             Statement s = c.createStatement()) {
            s.execute("CREATE DATABASE " + name);
        } catch (SQLException e) {
            throw new IllegalStateException("Could not create test database", e);
        }
        return pg.getJdbcUrl("postgres", name);
    }

    /**
     * A test that restarts the application against the same database passes that
     * database's URL as the property {@code test.database.url}; otherwise every
     * context gets a new, empty database.
     */
    public static final String REUSE_DATABASE_PROPERTY = "test.database.url";

    @Override
    public void postProcessEnvironment(ConfigurableEnvironment environment, SpringApplication application) {
        String reuse = environment.getProperty(REUSE_DATABASE_PROPERTY);
        environment.getPropertySources().addFirst(new MapPropertySource("embeddedPostgresTestDatabase", Map.of(
                "spring.datasource.url", reuse != null ? reuse : newDatabaseUrl(),
                "spring.datasource.username", "postgres",
                "spring.datasource.password", "")));
    }

    @Override
    public int getOrder() {
        return Ordered.LOWEST_PRECEDENCE;
    }
}
