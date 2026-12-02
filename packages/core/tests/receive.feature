Feature: Mail is received and sent

  @criterion-1
  Scenario: A developer receives a delivery for two mailboxes
    Given a receiver made with createReceiver over the seed directory
    When it receives one message for two addresses, and then the same delivery again
    Then each mailbox holds the delivered bytes once, and the second delivery adds nothing
