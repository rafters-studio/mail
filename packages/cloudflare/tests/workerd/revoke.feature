Feature: Revoking a mailbox ends every session logged in to it

  @criterion-1
  Scenario: Whoever runs mail revokes a mailbox
    Given a mailbox with a selected session, an idling session, a logged-in unselected session and another password's session
    When whoever runs mail revokes the mailbox
    Then every session is told BYE and closed, and the revoke reports how many it told and closed

  @criterion-2
  Scenario: A mailbox is revoked while its mail app is sending
    Given a submission session logged in to the mailbox, partway through receiving a message
    When the mailbox is revoked
    Then the session is closed, and the message is not sent

  @criterion-3
  Scenario: A mail app whose session cannot be registered is not logged in
    Given a mailbox that rejects a registration
    When a mail app logs in over IMAP, and over submission, with a correct password
    Then neither is logged in

  @criterion-4
  Scenario: New mail reaches the sessions registered with a mailbox
    Given a mailbox with an idling IMAP session and a logged-in unselected one
    When new mail arrives
    Then the idling session is told, and neither session is closed

  @criterion-5
  Scenario: A session that does not answer a revoke is told again
    Given a mailbox with one registered session that never answers and one that answers
    When whoever runs mail revokes the mailbox, and later revokes it again
    Then the first revoke counts the silent session as failed, and the second tells it again
