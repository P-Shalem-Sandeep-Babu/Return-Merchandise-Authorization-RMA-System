package com.intellireturn.rma.domain;

import com.intellireturn.rma.domain.RmaEnums.RmaStatus;
import org.springframework.http.HttpStatus;

public final class RmaExceptions {
  private RmaExceptions() {}

  public static class ApiException extends RuntimeException {
    private final HttpStatus status;
    private final String errorCode;

    public ApiException(HttpStatus status, String errorCode, String message) {
      super(message);
      this.status = status;
      this.errorCode = errorCode;
    }

    public HttpStatus getStatus() {
      return status;
    }

    public String getErrorCode() {
      return errorCode;
    }
  }

  public static class OptimisticLockException extends RuntimeException {
    public OptimisticLockException(String entity, String id) {
      super("OptimisticLockException: Concurrent modification detected on " + entity + " (" + id + "). Please refresh and retry.");
    }
  }

  public static class InvalidStateTransitionException extends RuntimeException {
    private final RmaStatus currentStatus;
    private final RmaStatus targetStatus;

    public InvalidStateTransitionException(RmaStatus currentStatus, RmaStatus targetStatus, String detail) {
      super(
          "InvalidStateTransitionException: Illegal transition from " + currentStatus + " to " + targetStatus
              + (detail != null && !detail.isBlank() ? ". " + detail : ".")
      );
      this.currentStatus = currentStatus;
      this.targetStatus = targetStatus;
    }

    public RmaStatus getCurrentStatus() {
      return currentStatus;
    }

    public RmaStatus getTargetStatus() {
      return targetStatus;
    }
  }
}
