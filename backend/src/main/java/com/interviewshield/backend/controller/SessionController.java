package com.interviewshield.backend.controller;

import com.interviewshield.backend.dto.CreateSessionRequest;
import com.interviewshield.backend.service.SessionService;
import com.interviewshield.backend.service.SessionAuthorizationService;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.security.core.Authentication;

import java.util.Map;
import java.util.List;

@RestController
@RequestMapping("/api/sessions")
public class SessionController {

    @Autowired
    private SessionService sessionService;

    @Autowired
    private SessionAuthorizationService authorization;

    @Autowired
    private com.interviewshield.backend.service.AudioProcessingService audioProcessing;

    @PostMapping("/{code}/participation")
    public ResponseEntity<Map<String, Object>> joinSession(@PathVariable String code, Authentication authentication) {
        return ResponseEntity.ok(authorization.join(code, authentication == null ? null : authentication.getName()));
    }

    @GetMapping("/{code}/problem")
    public ResponseEntity<Map<String, Object>> getProblem(@PathVariable String code, Authentication authentication) {
        return ResponseEntity.ok(sessionService.getProblem(code, authentication == null ? null : authentication.getName()));
    }

    @PutMapping("/{code}/problem")
    public ResponseEntity<Map<String, Object>> updateProblem(@PathVariable String code,
            @RequestBody SessionService.ProblemUpdate request, Authentication authentication) {
        return ResponseEntity.ok(sessionService.updateProblem(code,
            authentication == null ? null : authentication.getName(), request));
    }

    @PostMapping
    public ResponseEntity<Map<String, Object>> createSession(@RequestBody CreateSessionRequest request, Authentication authentication) {
        if (authentication == null || authentication.getName() == null) {
            return ResponseEntity.status(401).body(Map.of("error", "Unauthorized"));
        }
        Map<String, Object> response = sessionService.createSession(request, authentication.getName());
        if (response.containsKey("error")) {
            String err = (String) response.get("error");
            if ("Unauthorized".equals(err)) {
                return ResponseEntity.status(401).body(response);
            }
            if ("Forbidden".equals(err)) {
                return ResponseEntity.status(403).body(response);
            }
            return ResponseEntity.status(400).body(response);
        }
        return ResponseEntity.ok(response);
    }

    @GetMapping("/mine")
    public ResponseEntity<List<Map<String, Object>>> getMySessions(Authentication authentication) {
        return ResponseEntity.ok(sessionService.getSessionsForInterviewer(authentication.getName()));
    }

    @GetMapping("/{code}")
    public ResponseEntity<Map<String, Object>> getSession(@PathVariable String code, Authentication authentication) {
        String email = authentication != null ? authentication.getName() : null;
        Map<String, Object> response = sessionService.getSessionByCode(code, email);
        if (response.containsKey("error")) {
            String err = (String) response.get("error");
            if ("Forbidden".equals(err)) {
                return ResponseEntity.status(403).body(response);
            }
            return ResponseEntity.status(404).body(response);
        }
        return ResponseEntity.ok(response);
    }

    @RequestMapping(value = "/{code}/end", method = {RequestMethod.POST, RequestMethod.PUT})
    public ResponseEntity<Map<String, Object>> endSession(@PathVariable String code, Authentication authentication) {
        if (authentication == null || authentication.getName() == null) {
            return ResponseEntity.status(401).body(Map.of("error", "Unauthorized"));
        }
        Map<String, Object> response = sessionService.endSession(code, authentication.getName());
        if (response.containsKey("error")) {
            String err = (String) response.get("error");
            if ("Session not found".equals(err)) {
                return ResponseEntity.status(404).body(response);
            }
            if ("Forbidden".equals(err)) {
                return ResponseEntity.status(403).body(response);
            }
            if ("Unauthorized".equals(err)) {
                return ResponseEntity.status(401).body(response);
            }
            return ResponseEntity.status(400).body(response);
        }
        return ResponseEntity.ok(response);
    }

    @GetMapping("/{code}/ai-report")
    public ResponseEntity<Map<String, Object>> getAiReport(@PathVariable String code, Authentication authentication) {
        if (authentication == null || authentication.getName() == null) {
            return ResponseEntity.status(401).body(Map.of("error", "Unauthorized"));
        }
        Map<String, Object> response = sessionService.getAiReport(code, authentication.getName());
        if (!response.containsKey("error")) response.putAll(audioProcessing.availability(code, authentication.getName()));
        if (response.containsKey("error")) {
            String err = (String) response.get("error");
            if ("Forbidden".equals(err)) return ResponseEntity.status(403).body(response);
            if ("Session not found".equals(err)) return ResponseEntity.status(404).body(response);
            return ResponseEntity.status(400).body(response);
        }
        return ResponseEntity.ok(response);
    }

    @PostMapping("/{code}/process-audio")
    public ResponseEntity<Map<String, Object>> processAudio(
            @PathVariable String code,
            @RequestParam("audio") org.springframework.web.multipart.MultipartFile audioFile,
            Authentication authentication
    ) {
        if (authentication == null || authentication.getName() == null) {
            return ResponseEntity.status(401).body(Map.of("error", "Unauthorized"));
        }
        authorization.requireOwner(code, authentication.getName());
        if (audioFile == null || audioFile.isEmpty()) {
            return ResponseEntity.badRequest().body(Map.of("error", "Empty audio recording"));
        }
        return ResponseEntity.status(202).body(audioProcessing.upload(code, authentication.getName(), audioFile));
    }

    @PostMapping("/{code}/retry-audio")
    public ResponseEntity<Map<String, Object>> retryAudio(@PathVariable String code, Authentication authentication) {
        return ResponseEntity.status(202).body(audioProcessing.retry(code, authentication == null ? null : authentication.getName()));
    }

    @DeleteMapping("/{code}")
    public ResponseEntity<Map<String, Object>> deleteSession(@PathVariable String code, Authentication authentication) {
        if (authentication == null || authentication.getName() == null) {
            return ResponseEntity.status(401).body(Map.of("error", "Unauthorized"));
        }
        Map<String, Object> response = sessionService.deleteSession(code, authentication.getName());
        if (response.containsKey("error")) {
            String err = (String) response.get("error");
            if ("Session not found".equals(err)) {
                return ResponseEntity.status(404).body(response);
            }
            if ("Forbidden".equals(err)) {
                return ResponseEntity.status(403).body(response);
            }
            return ResponseEntity.status(400).body(response);
        }
        return ResponseEntity.ok(response);
    }

    @PostMapping("/{code}/ready")
    public ResponseEntity<Map<String, Object>> markReady(
            @PathVariable String code,
            @RequestBody Map<String, String> body,
            Authentication authentication) {
        if (authentication == null || authentication.getName() == null) {
            return ResponseEntity.status(401).body(Map.of("error", "Unauthorized"));
        }
        String role = body.getOrDefault("role", "");
        String photoBase64 = body.getOrDefault("photoBase64", "");
        Map<String, Object> response = sessionService.markParticipantReady(code, role, photoBase64, authentication.getName());
        if (response.containsKey("error")) {
            String err = (String) response.get("error");
            if ("Unauthorized".equals(err)) return ResponseEntity.status(401).body(response);
            if ("Forbidden".equals(err)) return ResponseEntity.status(403).body(response);
            if ("Session not found".equals(err)) return ResponseEntity.status(404).body(response);
            return ResponseEntity.status(400).body(response);
        }
        return ResponseEntity.ok(response);
    }

    @GetMapping("/{code}/readiness")
    public ResponseEntity<Map<String, Object>> getReadiness(
            @PathVariable String code,
            Authentication authentication) {
        if (authentication == null || authentication.getName() == null) {
            return ResponseEntity.status(401).body(Map.of("error", "Unauthorized"));
        }
        Map<String, Object> response = sessionService.getReadiness(code, authentication.getName());
        if (response.containsKey("error")) {
            String err = (String) response.get("error");
            if ("Unauthorized".equals(err)) return ResponseEntity.status(401).body(response);
            if ("Session not found".equals(err)) return ResponseEntity.status(404).body(response);
            return ResponseEntity.status(400).body(response);
        }
        return ResponseEntity.ok(response);
    }
}
