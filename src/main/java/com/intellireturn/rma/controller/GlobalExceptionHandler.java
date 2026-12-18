package com.intellireturn.rma.controller;

import com.intellireturn.rma.domain.RmaExceptions.*;
import java.util.Map;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.MissingServletRequestParameterException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.multipart.MaxUploadSizeExceededException;

@RestControllerAdvice
public class GlobalExceptionHandler {
  private static final Logger log = LoggerFactory.getLogger(GlobalExceptionHandler.class);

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

  @ExceptionHandler({HttpMessageNotReadableException.class, MissingServletRequestParameterException.class})
  public ResponseEntity<Map<String, Object>> handleMalformedRequest(Exception ex) {
    return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(Map.of(
        "error", "Bad Request",
        "message", "Malformed or incomplete request payload."
    ));
  }

  @ExceptionHandler(MaxUploadSizeExceededException.class)
  public ResponseEntity<Map<String, Object>> handleMaxUpload(MaxUploadSizeExceededException ex) {
    return ResponseEntity.status(HttpStatus.PAYLOAD_TOO_LARGE).body(Map.of(
        "error", "Payload Too Large",
        "message", "Uploaded file exceeds the maximum allowed size (8 MB)."
    ));
  }

  @ExceptionHandler(Exception.class)
  public ResponseEntity<Map<String, Object>> handleUnexpected(Exception ex) {
    log.error("Unhandled server exception", ex);
    return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR).body(Map.of(
        "error", "Internal Server Error",
        "message", "An unexpected server error occurred. Please try again."
    ));
  }
}
