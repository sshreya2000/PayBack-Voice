package com.aibridge.paybackvoice;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.scheduling.annotation.EnableScheduling;

@SpringBootApplication
@EnableScheduling
public class PayBackVoiceApplication {
    public static void main(String[] args) {
        SpringApplication.run(PayBackVoiceApplication.class, args);
    }
}
