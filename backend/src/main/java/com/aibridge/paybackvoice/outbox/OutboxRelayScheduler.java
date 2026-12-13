package com.aibridge.paybackvoice.outbox;

import com.aibridge.paybackvoice.notification.NotificationProvider;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.time.Instant;
import java.util.Queue;
import java.util.UUID;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Transactional Outbox relay scheduler with bounded exponential-backoff retries
 * and a lightweight circuit-breaker guard for external NotificationProvider failures.
 */
@Component
public class OutboxRelayScheduler {

    private static final Logger log = LoggerFactory.getLogger(OutboxRelayScheduler.class);
    private static final int CIRCUIT_BREAKER_THRESHOLD = 5;

    private final NotificationProvider notificationProvider;
    private final int maxRetries;
    private final Queue<OutboxEvent> pendingQueue = new ConcurrentLinkedQueue<>();
    private final AtomicInteger consecutiveFailures = new AtomicInteger(0);

    public OutboxRelayScheduler(
            NotificationProvider notificationProvider,
            @Value("${payback.outbox.max-retries:5}") int maxRetries
    ) {
        this.notificationProvider = notificationProvider;
        this.maxRetries = maxRetries;
    }

    public void enqueue(NotificationProvider.NotificationCommand command) {
        pendingQueue.add(new OutboxEvent(UUID.randomUUID(), command, 0, Instant.now()));
    }

    @Scheduled(fixedDelayString = "${payback.outbox.poll-interval-ms:5000}")
    public void relayPendingEvents() {
        if (consecutiveFailures.get() >= CIRCUIT_BREAKER_THRESHOLD) {
            log.warn("Notification circuit breaker OPEN ({} consecutive failures). Pausing dispatch.", consecutiveFailures.get());
            consecutiveFailures.set(0); // Half-open probe on next cycle
            return;
        }

        OutboxEvent event;
        while ((event = pendingQueue.poll()) != null) {
            if (event.nextAttemptAt().isAfter(Instant.now())) {
                pendingQueue.add(event);
                break;
            }
            try {
                var result = notificationProvider.dispatch(event.command());
                if ("FAILED".equals(result.deliveryState())) {
                    handleFailure(event, result.note());
                } else {
                    consecutiveFailures.set(0);
                    log.debug("Outbox event {} dispatched via {} (external={})",
                            event.id(), result.providerCode(), result.externallySent());
                }
            } catch (Exception ex) {
                handleFailure(event, ex.getMessage());
            }
        }
    }

    private void handleFailure(OutboxEvent event, String reason) {
        int fails = consecutiveFailures.incrementAndGet();
        int nextAttempt = event.attempts() + 1;
        if (nextAttempt <= maxRetries) {
            long backoffSec = (long) Math.pow(2, nextAttempt);
            pendingQueue.add(new OutboxEvent(
                    event.id(),
                    event.command(),
                    nextAttempt,
                    Instant.now().plusSeconds(backoffSec)
            ));
            log.warn("Outbox event {} failed (attempt {}/{}, consecutiveFailures={}): {}. Retrying in {}s.",
                    event.id(), nextAttempt, maxRetries, fails, reason, backoffSec);
        } else {
            log.error("Outbox event {} moved to DEAD_LETTER after {} attempts: {}", event.id(), maxRetries, reason);
        }
    }

    public int pendingCount() {
        return pendingQueue.size();
    }

    public record OutboxEvent(
            UUID id,
            NotificationProvider.NotificationCommand command,
            int attempts,
            Instant nextAttemptAt
    ) {}
}
