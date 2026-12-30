Feature: A mail app reads mail over IMAP

  @criterion-1
  Scenario: A mail app works through a whole session, however its bytes arrive
    Given mail's IMAP session, and the client steps of the transcript, headers, vanish and renumbered goldens
    When a mail app logs in, lists and opens mailboxes, reads, flags, searches and deletes messages and waits for new mail, sending each step once whole and once one byte at a time
    Then every response equals the golden, byte for byte

  @criterion-2
  Scenario: Someone guessing a password is cut off at the third failure
    Given mail's IMAP session, and the client steps of the lockout golden
    When a client sends each step
    Then every response equals the golden, and the third failed login ends the session

  @criterion-3
  Scenario: A mail app that sends malformed commands is told why, and the session carries on
    Given mail's IMAP session, and the client steps of the malformed golden
    When a mail app sends each step
    Then each malformed command is answered with its reason, and the command after it is read and answered

  @criterion-4
  Scenario: A client that floods the session is disconnected
    Given mail's IMAP session, and the client steps of the toobig, longline and idlelong goldens
    When a client sends each step
    Then the session ends, its last response naming why
