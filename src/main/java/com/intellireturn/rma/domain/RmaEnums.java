package com.intellireturn.rma.domain;

public final class RmaEnums {
  private RmaEnums() {}

  public enum UserRole {
    CUSTOMER,
    SUPPORT_AGENT,
    ADMIN,
    WAREHOUSE_OPS
  }

  public enum RmaStatus {
    REQUESTED,
    PENDING_REVIEW,
    AI_AUTO_APPROVED,
    APPROVED,
    REJECTED,
    IN_TRANSIT,
    RECEIVED,
    INSPECTED,
    RESOLVED
  }

  public enum ReasonCode {
    DAMAGED_IN_TRANSIT,
    DEFECTIVE,
    WRONG_ITEM,
    NOT_AS_DESCRIBED,
    CHANGED_MIND
  }

  public enum ResolutionType {
    FULL_REFUND,
    PARTIAL_REFUND,
    REPLACEMENT,
    STORE_CREDIT
  }

  public enum AiRecommendedAction {
    AUTO_APPROVE,
    APPROVE_WITH_FEE,
    ESCALATE_HUMAN,
    REJECT
  }

  public enum ConditionGrade {
    GRADE_A_NEW,
    GRADE_B_OPEN_BOX,
    GRADE_C_DEFECTIVE,
    GRADE_F_FRAUD_WRONG_ITEM
  }

  public enum Disposition {
    RESTOCK_SELLABLE,
    MOVE_TO_REFURB,
    SCRAP_WRITE_OFF,
    REJECT_RETURN_TO_SENDER
  }

  public enum ActorType {
    CUSTOMER,
    SYSTEM_AI,
    SUPPORT_AGENT,
    ADMIN,
    WAREHOUSE_OPS
  }
}
