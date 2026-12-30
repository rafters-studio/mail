Feature: Mail is received and sent

  @criterion-9
  Scenario: A provider reports what happened to a sent message
    Given the sending Worker with the send log on D1, and a message it sent
    When Resend posts an authentic webhook for it, and Cloudflare's sending events for it arrive on the queue
    Then the send log holds what happened to each recipient, once, and a webhook that is not authentic, or comes to a path nobody registered, is refused

  @criterion-10
  Scenario: Whoever runs mail releases a held recipient
    Given the send log holding a recipient as unknown
    When whoever runs mail runs the release statement for that recipient, and the message is sent again
    Then that recipient is reached
