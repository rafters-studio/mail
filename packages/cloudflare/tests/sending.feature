Feature: Mail is received and sent

  @criterion-9
  Scenario: A provider reports what happened to a sent message
    Given the sending Worker with the send log on D1, and a message it sent
    When Resend posts an authentic webhook for it, and Cloudflare's sending events for it arrive on the queue
    Then the send log holds what happened to each recipient, once, and a webhook that is not authentic is refused

  @criterion-10
  Scenario: Whoever runs mail releases a held recipient
    Given the send log holding a recipient as unknown
    When whoever runs mail runs the release statement for that recipient, and the message is sent again
    Then that recipient is reached

  @criterion-12
  Scenario: A later bounce reaches the mailbox that sent the message
    Given a message a person sent, whose sending address has since moved to another mailbox
    When the provider reports it bounced
    Then the notice arrives in the mailbox that sent it, never the address's new one
