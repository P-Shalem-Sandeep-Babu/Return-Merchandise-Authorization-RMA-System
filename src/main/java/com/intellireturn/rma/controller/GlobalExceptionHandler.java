package com.intellireturn.rma.controller;

import com.intellireturn.rma.domain.RmaExceptions.*;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

@RestControllerAdvice
public class GlobalExceptionHandler {

  @ExceptionHandler(ApiException.class)
  public ResponseEntity<Map<String, Object>> handleApi(ApiException ex) {
    return ResponseEntity.status(ex.getStatus()).body(Map.of(
        "error", ex.getErrorCode(),
        "message", ex.getMessage()
    ));
  }

  @ExceptionHandler(InvalidStateTransitionException.class)
  public ResponseEntity<Map<String, Object>> handleInvalidTransition(InvalidStateTransitionException ex) {
    return ResponseEntity.status(HttpStatus.CONFLICT).body(Map.of(
        "error", "InvalidStateTransitionException",
        "message", ex.getMessage(),
        "currentStatus", ex.getCurrentStatus().name(),
        "targetStatus", ex.getTargetStatus().name()
    ));
  }

  @ExceptionHandler(OptimisticLockException.class)
  public ResponseEntity<Map<String, Object>> handleOptimisticLock(OptimisticLockException ex) {
    return ResponseEntity.status(HttpStatus.CONFLICT).body(Map.of(
        "error", "OptimisticLockException",
        "message", ex.getMessage()
    ));
  }

  @ExceptionHandler(IllegalArgumentException.class)
  public ResponseEntity<Map<String, Object>> handleBadArg(IllegalArgumentException ex) {
    return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(Map.of(
        "error", "Bad Request",
        "message", ex.getMessage()
    ));
  }

  @ExceptionHandler(IllegalStateException.class)
  public ResponseEntity<Map<String, Object>> handleConflict(IllegalStateException ex) {
    HttpStatus status = ex.getMessage() != null && ex.getMessage().startsWith("Insufficient stock")
        ? HttpStatus.CONFLICT
        : HttpStatus.INTERNAL_SERVER_ERROR;
    return ResponseEntity.status(status).body(Map.of(
        "error", status == HttpStatus.CONFLICT ? "Conflict" : "Internal Server Error",
        "message", ex.getMessage() != null ? ex.getMessage() : "Unexpected error"
    ));
  }
}
