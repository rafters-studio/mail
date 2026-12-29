Feature: Mail is received and sent

  @criterion-7
  Scenario: A developer sends a written message and learns what happened to each recipient
    Given a real SMTP server, and smtpTransport opening a connection to it
    When the developer sends a written message to three recipients, one of whom the server refuses
    Then the server holds the message byte for byte, and the developer gets one outcome for each recipient

  @criterion-8
  Scenario: Sending again reaches only the recipients not yet reached
    Given createSender over a send log, and a message sent once with one recipient refused for now and one accepted
    When the developer sends the same message again
    Then only the recipient not yet reached is sent to, and nobody is sent to twice
