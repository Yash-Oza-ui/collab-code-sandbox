package com.collabcode.execution.config;

import jakarta.servlet.ReadListener;
import jakarta.servlet.ServletInputStream;
import jakarta.servlet.ServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * White-box tests for {@link RequestBodySizeLimitFilter} (NFR15 request body limit).
 *
 * <p>Before these tests, JaCoCo showed that no test reached the 413 response (lines 55-62),
 * the invalid-limit guard (line 44) or the isFinished, isReady and setReadListener methods
 * of the wrapped input stream (lines 78-97). Each test
 * names the decision outcome of the CFG in docs/testing/white-box-unit-testing.md.
 */
class RequestBodySizeLimitFilterWhiteBoxTest {

    private static RequestBodySizeLimitFilter filter(long maxBytes) {
        ExecutionLimitsProperties limits = new ExecutionLimitsProperties();
        limits.setMaxRequestBodyBytes(maxBytes);
        return new RequestBodySizeLimitFilter(limits);
    }

    private static MockHttpServletRequest post(String uri, byte[] body) {
        MockHttpServletRequest request = new MockHttpServletRequest("POST", uri);
        request.setContent(body);
        request.setContentType("application/json");
        return request;
    }

    private static byte[] bytes(int n) {
        return "x".repeat(n).getBytes(StandardCharsets.UTF_8);
    }

    // ----- D1: limit validation (line 43) -----

    @Test
    @DisplayName("D1 T (max <= 0): a zero limit is a configuration error")
    void zeroLimit_isRejectedAsMisconfiguration() {
        MockFilterChain chain = new MockFilterChain();
        assertThatThrownBy(() -> filter(0).doFilter(post("/v1/runs", bytes(1)), new MockHttpServletResponse(), chain))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("max-request-body-bytes must be between 1 and");
        assertThat(chain.getRequest()).isNull();
    }

    @Test
    @DisplayName("D1 T (max >= Integer.MAX_VALUE): a limit that cannot be read into one array is rejected")
    void hugeLimit_isRejectedAsMisconfiguration() {
        MockFilterChain chain = new MockFilterChain();
        assertThatThrownBy(() -> filter(Integer.MAX_VALUE)
                .doFilter(post("/v1/runs", bytes(1)), new MockHttpServletResponse(), chain))
                .isInstanceOf(IllegalStateException.class);
        assertThat(chain.getRequest()).isNull();
    }

    // ----- D2: size check (line 53) -----

    @Test
    @DisplayName("D2 T (body > max): max + 1 bytes gives 413 with a JSON body and the controller is not called")
    void bodyOneByteOverLimit_gets413() throws Exception {
        MockHttpServletResponse response = new MockHttpServletResponse();
        MockFilterChain chain = new MockFilterChain();

        filter(100).doFilter(post("/v1/runs", bytes(101)), response, chain);

        assertThat(response.getStatus()).isEqualTo(HttpServletResponse.SC_REQUEST_ENTITY_TOO_LARGE);
        assertThat(response.getContentType()).startsWith("application/json");
        assertThat(response.getContentAsString())
                .isEqualTo("{\"status\":413,\"error\":\"Payload Too Large\","
                        + "\"message\":\"Request body exceeds the configured limit.\"}");
        assertThat(chain.getRequest()).isNull();
    }

    @Test
    @DisplayName("D2 T (body > max, no Content-Length): a chunked body one byte over the limit gives 413")
    void chunkedBodyOverLimit_gets413() throws Exception {
        // MC/DC case A=true, B=false: only the bytes actually read can trigger the limit.
        MockHttpServletRequest request = new MockHttpServletRequest("POST", "/v1/runs") {
            @Override
            public long getContentLengthLong() {
                return -1; // length unknown, as with Transfer-Encoding: chunked
            }
        };
        request.setContent(bytes(101));
        MockHttpServletResponse response = new MockHttpServletResponse();
        MockFilterChain chain = new MockFilterChain();

        filter(100).doFilter(request, response, chain);

        assertThat(response.getStatus()).isEqualTo(413);
        assertThat(chain.getRequest()).isNull();
    }

    @Test
    @DisplayName("D2 T (Content-Length > max): a declared length over the limit gives 413 even if fewer bytes arrive")
    void declaredContentLengthOverLimit_gets413() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest("POST", "/internal/runs") {
            @Override
            public long getContentLengthLong() {
                return 5_000;
            }
        };
        request.setContent(bytes(10));
        MockHttpServletResponse response = new MockHttpServletResponse();
        MockFilterChain chain = new MockFilterChain();

        filter(100).doFilter(request, response, chain);

        assertThat(response.getStatus()).isEqualTo(413);
        assertThat(chain.getRequest()).isNull();
    }

    @Test
    @DisplayName("D2 F boundary (body == max): exactly max bytes pass and the controller reads the same bytes")
    void bodyExactlyAtLimit_isPassedOnUnchanged() throws Exception {
        byte[] body = bytes(100);
        MockHttpServletResponse response = new MockHttpServletResponse();
        MockFilterChain chain = new MockFilterChain();

        filter(100).doFilter(post("/v1/runs", body), response, chain);

        assertThat(response.getStatus()).isEqualTo(200);
        ServletRequest passed = chain.getRequest();
        assertThat(passed).isNotNull();
        ServletInputStream in = passed.getInputStream();
        assertThat(in.isReady()).isTrue();
        assertThat(in.isFinished()).isFalse();
        assertThat(in.readAllBytes()).isEqualTo(body);
        assertThat(in.isFinished()).isTrue();
    }

    // ----- shouldNotFilter (lines 30-31) -----

    @Test
    @DisplayName("shouldNotFilter: only POST /v1/runs and POST /internal/runs are size-checked")
    void otherMethodsAndPaths_areNotChecked() throws Exception {
        for (MockHttpServletRequest request : List.of(
                new MockHttpServletRequest("GET", "/v1/runs"),
                post("/v1/analyses", bytes(500)),
                post("/v1/runs/abc", bytes(500)))) {
            request.setContent(bytes(500));
            MockHttpServletResponse response = new MockHttpServletResponse();
            MockFilterChain chain = new MockFilterChain();

            filter(100).doFilter(request, response, chain);

            assertThat(response.getStatus()).as(request.getMethod() + " " + request.getRequestURI())
                    .isEqualTo(200);
            assertThat(chain.getRequest()).isSameAs(request);
        }
    }

    // ----- wrapped stream: setReadListener (lines 87-97) -----

    private static ServletInputStream passedStream(byte[] body) throws Exception {
        MockFilterChain chain = new MockFilterChain();
        filter(100).doFilter(post("/v1/runs", body), new MockHttpServletResponse(), chain);
        return chain.getRequest().getInputStream();
    }

    private static final class RecordingListener implements ReadListener {
        final List<String> events = new ArrayList<>();
        private final ServletInputStream in;
        private final boolean drain;
        private final boolean fail;

        RecordingListener(ServletInputStream in, boolean drain, boolean fail) {
            this.in = in;
            this.drain = drain;
            this.fail = fail;
        }

        @Override
        public void onDataAvailable() throws IOException {
            events.add("data");
            if (fail) {
                throw new IOException("listener failed");
            }
            if (drain) {
                in.readAllBytes();
            }
        }

        @Override
        public void onAllDataRead() {
            events.add("all");
        }

        @Override
        public void onError(Throwable t) {
            events.add("error:" + t.getMessage());
        }
    }

    @Test
    @DisplayName("ReadListener: data then all-read when the listener drains the body")
    void readListener_drainingListener_getsDataThenAllRead() throws Exception {
        ServletInputStream in = passedStream(bytes(10));
        RecordingListener listener = new RecordingListener(in, true, false);
        in.setReadListener(listener);
        assertThat(listener.events).containsExactly("data", "all");
    }

    @Test
    @DisplayName("ReadListener: only data when the listener leaves bytes unread")
    void readListener_nonDrainingListener_getsDataOnly() throws Exception {
        ServletInputStream in = passedStream(bytes(10));
        RecordingListener listener = new RecordingListener(in, false, false);
        in.setReadListener(listener);
        assertThat(listener.events).containsExactly("data");
    }

    @Test
    @DisplayName("ReadListener: an empty body goes straight to all-read")
    void readListener_emptyBody_getsAllReadOnly() throws Exception {
        ServletInputStream in = passedStream(new byte[0]);
        RecordingListener listener = new RecordingListener(in, false, false);
        in.setReadListener(listener);
        assertThat(listener.events).containsExactly("all");
    }

    @Test
    @DisplayName("ReadListener: an IOException from the listener is reported through onError")
    void readListener_failingListener_getsOnError() throws Exception {
        ServletInputStream in = passedStream(bytes(10));
        RecordingListener listener = new RecordingListener(in, false, true);
        in.setReadListener(listener);
        assertThat(listener.events).containsExactly("data", "error:listener failed");
    }
}
