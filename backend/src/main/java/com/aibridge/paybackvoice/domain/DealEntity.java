package com.aibridge.paybackvoice.domain;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import jakarta.persistence.Version;

import java.math.BigDecimal;
import java.time.Instant;
import java.time.LocalDate;
import java.util.UUID;

@Entity
@Table(name = "deals")
public class DealEntity {

    @Id
    private UUID id;

    @Column(name = "merchant_id", nullable = false)
    private UUID merchantId;

    @Column(name = "customer_id")
    private UUID customerId;

    @Column(name = "quoted_amount", precision = 14, scale = 2, nullable = false)
    private BigDecimal quotedAmountInr = BigDecimal.ZERO;

    @Column(name = "agreed_amount", precision = 14, scale = 2, nullable = false)
    private BigDecimal agreedAmountInr;

    @Column(name = "advance_mentioned", precision = 14, scale = 2, nullable = false)
    private BigDecimal advanceMentionedInr = BigDecimal.ZERO;

    @Column(name = "verified_paid_amount", precision = 14, scale = 2, nullable = false)
    private BigDecimal verifiedPaidInr = BigDecimal.ZERO;

    @Column(name = "outstanding_amount", precision = 14, scale = 2, nullable = false)
    private BigDecimal outstandingAmountInr;

    @Column(name = "status", nullable = false, length = 32)
    private String status = "NEEDS_REVIEW";

    @Column(name = "payment_due_date")
    private LocalDate paymentDueDate;

    @Version
    @Column(name = "version", nullable = false)
    private long version = 0L;

    @Column(name = "created_at", nullable = false)
    private Instant createdAt = Instant.now();

    @Column(name = "updated_at", nullable = false)
    private Instant updatedAt = Instant.now();

    public void applyPayment(BigDecimal amountInr) {
        if ("COMPLETED".equals(status) || "CANCELLED".equals(status) || "REJECTED".equals(status)) {
            throw new IllegalStateException("Cannot apply payment to terminal deal status: " + status);
        }
        if (amountInr == null || amountInr.compareTo(BigDecimal.ZERO) <= 0) {
            throw new IllegalArgumentException("Payment amount must be positive.");
        }
        if (amountInr.compareTo(outstandingAmountInr) > 0) {
            throw new IllegalArgumentException("Overpayment prevented: payment exceeds outstanding balance.");
        }
        this.verifiedPaidInr = this.verifiedPaidInr.add(amountInr);
        this.outstandingAmountInr = this.agreedAmountInr.subtract(this.verifiedPaidInr).max(BigDecimal.ZERO);
        this.status = this.outstandingAmountInr.compareTo(BigDecimal.ZERO) == 0 ? "COMPLETED" : "PARTIALLY_PAID";
        this.updatedAt = Instant.now();
    }

    public UUID getId() { return id; }
    public void setId(UUID id) { this.id = id; }
    public UUID getMerchantId() { return merchantId; }
    public void setMerchantId(UUID merchantId) { this.merchantId = merchantId; }
    public UUID getCustomerId() { return customerId; }
    public void setCustomerId(UUID customerId) { this.customerId = customerId; }
    public BigDecimal getQuotedAmountInr() { return quotedAmountInr; }
    public void setQuotedAmountInr(BigDecimal quotedAmountInr) { this.quotedAmountInr = quotedAmountInr; }
    public BigDecimal getAgreedAmountInr() { return agreedAmountInr; }
    public void setAgreedAmountInr(BigDecimal agreedAmountInr) { this.agreedAmountInr = agreedAmountInr; }
    public BigDecimal getAdvanceMentionedInr() { return advanceMentionedInr; }
    public void setAdvanceMentionedInr(BigDecimal advanceMentionedInr) { this.advanceMentionedInr = advanceMentionedInr; }
    public BigDecimal getVerifiedPaidInr() { return verifiedPaidInr; }
    public BigDecimal getOutstandingAmountInr() { return outstandingAmountInr; }
    public void setOutstandingAmountInr(BigDecimal outstandingAmountInr) { this.outstandingAmountInr = outstandingAmountInr; }
    public String getStatus() { return status; }
    public void setStatus(String status) { this.status = status; }
    public LocalDate getPaymentDueDate() { return paymentDueDate; }
    public void setPaymentDueDate(LocalDate paymentDueDate) { this.paymentDueDate = paymentDueDate; }
    public long getVersion() { return version; }
}
