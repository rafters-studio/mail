Feature: A person sends mail from a mail app

  @criterion-1
  Scenario: A person's mail app logs in and sends a message, however its bytes arrive
    Given mail's submission session, and the client steps of its golden transcript
    When a mail app sends each step, once whole and once one byte at a time
    Then every response equals the golden, and the message is handed on once

  @criterion-2
  Scenario: A real mail client sends through the session
    Given Python's smtplib against a local server hosting the session
    When it logs in and sends a message with a blind copy and a line that starts with a period
    Then the message is accepted and handed on as written, less its blind copy

  @criterion-3
  Scenario: Nobody sends without logging in
    Given mail's submission session
    When a client sends a message without logging in
    Then every command is refused, and nothing is handed on

  @criterion-4
  Scenario: A person sends only as their own addresses
    Given a person logged in to the submission session
    When they send as one of their own addresses, and then as someone else's
    Then the first is accepted and the second is refused

  @criterion-5
  Scenario: Blind copies are removed, and nothing else changes
    Given a person logged in to the submission session
    When they send a message with blind copies
    Then the message handed on names no blind copy, and every other byte is as they sent it

  @criterion-6
  Scenario: A message that hides commands is refused, and the session stays in step
    Given a person logged in to the submission session
    When they send a message whose body holds a line ending that could end the message early
    Then the message is refused, and the next command is read as a command
